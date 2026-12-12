/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import type { PlannedScapeExportAsset } from '../src/common/editor/scape-export-plan.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import type { ScapeArchiveEntry, ScapeManifest } from '../src/common/scape/archive-envelope.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeProjectAssetExtension } from '../src/soundscaper/editor-scape-assets.ts';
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

function textEntry(filename: string, bytes: Uint8Array): ScapeArchiveEntry {
	return { filename, directory: false, encrypted: false, compressionMethod: 0,
		compressedSize: bytes.byteLength, uncompressedSize: bytes.byteLength,
		async getData(writable, options) {
			if (options?.checkOverlappingEntryOnly) return;
			const writer = writable.getWriter();
			try { await writer.write(bytes); await writer.close(); }
			finally { writer.releaseLock(); }
		} };
}
