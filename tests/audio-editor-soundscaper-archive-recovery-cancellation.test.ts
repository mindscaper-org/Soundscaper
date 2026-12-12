/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import type { PlannedScapeExportAsset } from '../src/common/editor/scape-export-plan.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import type { ScapeArchiveEntry, ScapeManifest } from '../src/common/scape/archive-envelope.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeProjectAssetExtension } from '../src/soundscaper/editor-scape-assets.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { recoverSoundscaperScape } from '../src/soundscaper/editor-scape-recovery.ts';
import { deferred } from './helpers/async-test-control.ts';

void test('cancelling archive recovery during asset planning releases the reader before the planner settles', async () => {
	const controller = new AbortController();
	const reason = new DOMException('Recovery cancelled', 'AbortError');
	const plannerStarted = deferred<void>();
	const plan = deferred<readonly PlannedScapeExportAsset[]>();
	let closeCalls = 0;
	let consumeCalls = 0;
	const recovery = recoverSoundscaperScape(new Blob(), {
		signal: controller.signal,
		archiveReaderFactory: () => ({
			async *getEntriesGenerator() { yield* archiveEntries(); return true; },
			async close() { closeCalls++; },
		}),
		projectAssetExtension: {
			...createSoundscaperScapeProjectAssetExtension(),
			planExportAssets: () => { plannerStarted.resolve(); return plan.promise; },
		},
	}, async () => { consumeCalls++; return {}; });
	const observed = recovery.then(() => null, (error: unknown) => error);
	try {
		await Promise.race([plannerStarted.promise, observed.then(result => {
			assert.fail(`Archive recovery ended before planning: ${String(result)}`);
		})]);
		controller.abort(reason);
		await nextTurn();
		assert.equal(closeCalls, 1);
		assert.equal(await observed, reason);
	} finally {
		plan.resolve([]);
		await observed;
	}
	assert.equal(consumeCalls, 0);
});

void test('archive recovery cannot stage verified PCM after its caller loses ownership', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await sender.close(); await recipient.close(); });
	const source = createAudioSource({ id: 'recovery-audio', frameCount: 2, sampleRate: 48_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'take', sourceId: source.id, durationFrames: 2 });
	const project = createSoundscaperProject({ id: 'revoked-recovery', sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'track', clipIds: [clip.id] })] });
	const sourceWriter = await sender.beginSourceWrite(source.id, source);
	await sourceWriter.write([Float32Array.of(0.25, 0.5)]);
	await sourceWriter.commit();
	const runtime = createSoundscaperScapeNativeRuntime();
	const exported = await runtime.exportScapeProject(project, sender);
	assert.ok(exported.blob);
	const asset = exported.manifest.assets.find(asset => asset.sourceId === source.id);
	assert.ok(asset);
	const reader = new ZipReader(new BlobReader(exported.blob));
	let audio: Uint8Array;
	try {
		const entry = (await reader.getEntries()).find(entry => entry.filename === asset.entry);
		assert.ok(entry && !entry.directory);
		audio = await entry.getData(new Uint8ArrayWriter());
	} finally { await reader.close(); }

	const encoder = new TextEncoder();
	const document = encoder.encode(serializeScapeProjectDocument({ ...project, metadata: { damaged: true } }));
	const manifest = { ...exported.manifest, project: { ...exported.manifest.project, size: document.byteLength, sha256: digestBytes(document) } };
	const controller = new AbortController();
	const reason = new DOMException('Recovery ownership ended', 'AbortError');
	const begin = recipient.beginSourceWrite.bind(recipient);
	let ownsRecovery = true;
	let writes = 0;
	let closes = 0;
	recipient.beginSourceWrite = async (...args) => { writes++; return begin(...args); };
	const operation = runtime.importScapeProject(exported.blob, recipient, {
		recover: true, stageForRead: true, signal: controller.signal,
		assertCurrent() { if (!ownsRecovery) throw reason; },
		archiveReaderFactory: () => ({
			async *getEntriesGenerator() {
				yield textEntry('project.json', document);
				yield textEntry('manifest.json', encoder.encode(JSON.stringify(manifest)));
				yield textEntry(asset.entry, audio, () => { ownsRecovery = false; });
				return true;
			},
			async close() { closes++; },
		}),
	}).then(async result => {
		await result.closeStagedRead?.();
		assert.fail('Recovery staged media after ownership ended.');
	});
	await assert.rejects(operation, error => error === reason);
	assert.equal(ownsRecovery, false);
	assert.equal(controller.signal.aborted, false);
	assert.equal(writes, 0);
	assert.equal(closes, 1);
	assert.deepEqual(await recipient.listProjects(), []);
});

function archiveEntries(): ScapeArchiveEntry[] {
	const damaged = { ...createSoundscaperProject({ id: 'cancel-recovery-archive' }), metadata: { damaged: true } };
	const encoder = new TextEncoder();
	const project = encoder.encode(serializeScapeProjectDocument(damaged));
	const manifest: ScapeManifest<'soundscaper'> = {
		format: 'scape-project', formatVersion: 1, createdAt: damaged.createdAt,
		project: { entry: 'project.json', size: project.byteLength, sha256: digestBytes(project),
			schemaFamily: 'soundscaper', schemaVersion: damaged.schemaVersion }, assets: [],
	};
	return [textEntry('project.json', project), textEntry('manifest.json', encoder.encode(JSON.stringify(manifest)))];
}

function textEntry(filename: string, bytes: Uint8Array, onRead?: () => void): ScapeArchiveEntry {
	return { filename, directory: false, encrypted: false, compressionMethod: 0,
		compressedSize: bytes.byteLength, uncompressedSize: bytes.byteLength,
		async getData(writable, options) {
			if (options?.checkOverlappingEntryOnly) return;
			const writer = writable.getWriter();
			try { await writer.write(bytes); await writer.close(); onRead?.(); }
			finally { writer.releaseLock(); }
		} };
}
