/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { createAssistanceTranscriptBodyPublicationV1 } from '../src/common/editor/assistance/transcript-body-publication-v1.ts';
import { ASSISTANCE_TRANSCRIPT_SCAPE_ENCODING_V1, ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1 } from '../src/common/editor/assistance/transcript-scape-asset-extension-v1.ts';
import { readTranscriptSourceBodies, RENDERED_TRANSCRIPT_RECIPE, visibleTranscriptReferences } from '../src/common/editor/assistance/transcript-source-bodies.ts';
import { transcriptWords } from '../src/common/editor/assistance/transcript.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const sampleRate = 48_000;

for (const damage of ['unrelated-metadata', 'missing-audio-timing-sentinel', 'conflicting-source-digest', 'conflicting-video-timing',
	'descriptor-mime', 'body-digest', 'corrupt-managed-pcm', 'duplicate-reference'] as const) {
	void test(`Archive Recover Copy reopens visible exact transcript bodies after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const projectId = 'recover-audio-transcript';
		const sequenceId = 'main-sequence';
		const entries = await Promise.all(['dialogue', 'narration'].map(async (id, index) => {
			const pcm = createFixtureSamples(192, (frame) => ((frame * (index + 3)) % 97 - 48) / 64);
			const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
			packet.setUint32(0, pcm.length, true);
			for (const [index, sample] of pcm.entries()) packet.setFloat32(4 + index * 4, sample, true);
			const digest = digestBytes(new Uint8Array(packet.buffer));
			const source = createAudioSource({ id, sampleRate, channelCount: 1, frameCount: pcm.length, contentSha256: digest });
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: pcm.length, timelineStartFrame: index * 192 });
			const track = createAudioTrack({ id: `${id}-track`, clipIds: [clip.id] });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			const word = index === 0 ? 'Dialogue' : 'Narration';
			const start = 16, end = 120;
			const published = createAssistanceTranscriptBodyPublicationV1({
				assetId: `${id}-transcript`, review: { kind: 'transcript', language: 'en', segments: [{
					startSeconds: start / sampleRate, endSeconds: end / sampleRate, text: word, speaker: null,
					words: [{ text: word, startSeconds: start / sampleRate, endSeconds: end / sampleRate, confidence: 0.9 }],
				}] }, selectedMedia: { selectionFence: {
					schemaFamily: 'soundscaper', schemaVersion: 1, projectId, revision: 0, sequenceId, occurrenceIds: [clip.id],
					sourceId: source.id, sourceSha256: digest, sourceStartFrame: 0, sourceEndFrame: pcm.length,
					linkMembershipSha256: '11'.repeat(32), timingAuthoritySha256: '22'.repeat(32),
				}, sampleRate, sourceVideoTimingSha256: null },
				model: { modelId: 'parakeet', artifactSha256s: ['99'.repeat(32)] }, recipe: { id: RENDERED_TRANSCRIPT_RECIPE, version: 1 },
			});
			const body = published.reference.body;
			await sender.writeMediaAsset(body.storageKey, new Blob([Uint8Array.from(published.bytes)], { type: body.mimeType }),
				{ name: `${body.sha256}.json`, mimeType: body.mimeType, kind: ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1, encoding: ASSISTANCE_TRANSCRIPT_SCAPE_ENCODING_V1 });
			return { pcm, source, clip, track, published, word, start, end };
		}));
		const project = createSoundscaperProject({ id: projectId, sampleRate, primarySequenceId: sequenceId,
			sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip), tracks: entries.map(({ track }) => track),
			assistanceAssets: entries.map(({ published }) => published.reference),
		});
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		assert.equal(exported.manifest.assets.filter(({ kind }) => kind === ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1).length, 2);
		const targetBody = entries[0]!.published.reference.body;
		const targetAudio = exported.manifest.assets.find(({ sourceId }) => sourceId === entries[0]!.source.id);
		assert.ok(targetAudio);
		const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { assistanceAssets: Record<string, unknown>[]; metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				const target = raw.assistanceAssets[0]!;
				if (damage === 'duplicate-reference') raw.assistanceAssets.push({ ...target, recipeVersion: 2 });
				delete target.sourceVideoTimingSha256;
				if (damage === 'conflicting-source-digest') target.sourceSha256 = 'f'.repeat(64);
				if (damage === 'conflicting-video-timing') target.sourceVideoTimingSha256 = 'f'.repeat(64);
			}
		});
		const archive = damage === 'descriptor-mime' ? await rewriteScapeManifest(edited, (manifest: unknown) => {
			const raw = manifest as { assets: { sourceId: string; mimeType?: string }[] };
			const descriptor = raw.assets.find(({ sourceId }) => sourceId === targetBody.storageKey);
			assert.ok(descriptor);
			descriptor.mimeType = 'application/json';
		}) : damage === 'body-digest' ? await corruptAssetBody(edited, `assistance-transcript/${targetBody.sha256}.json`, 0)
			: damage === 'corrupt-managed-pcm' ? await corruptAssetBody(edited, targetAudio.entry, 4) : edited;
		let sourceRebindNormalizations = 0;
		const freeze = Object.freeze;
		const observation = context.mock.method(Object, 'freeze', <Value>(value: Value) => {
			if (isObjectValue(value) && 'kind' in value && value.kind === 'transcript-v1'
				&& 'body' in value && new Error().stack?.includes('rebindSoundscaperProjectSourceIdentities')) sourceRebindNormalizations += 1;
			return freeze(value);
		});
		const result = await runtime.importScapeProject(archive, recipient, { recover: true }).finally(() => { observation.mock.restore(); });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const expectedEntries = damage === 'corrupt-managed-pcm' ? entries.slice(1) : entries;
		assert.deepEqual(reopened.clips, expectedEntries.map(({ clip }) => clip));
		if (damage === 'corrupt-managed-pcm') assert.equal(await recipient.getSourceMetadata(entries[0]!.source.storageKey), null);
		const reports = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.sourceVideoTimingSha256')) ?? [];
		for (const { source, pcm } of expectedEntries) {
			const stored: number[] = [];
			for await (const chunk of recipient.readSourceChunks(source.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcm]);
		}
		const visible = visibleTranscriptReferences({ ...reopened,
			tracks: reopened.tracks.map(track => ({ ...track })), sources: reopened.sources.map(source => ({ ...source })),
		});
		const loaded = await readTranscriptSourceBodies(visible, {
			async loadMediaAsset(key) { const stored = await recipient.loadMediaAsset(key); return stored ? canonicalMediaContentBlob(stored) : null; },
		}, () => {});
		const actual = loaded.map(({ reference, transcript }) => ({ id: reference.id,
			words: transcriptWords(transcript).map(({ text, startFrame, endFrame }) => [text, startFrame, endFrame]) }));
		const expected = [...entries].reverse().map(({ published, word, start, end }) => ({ id: published.reference.id, words: [[word, start, end]] }));
		assert.deepEqual(actual.find(({ id }) => id === 'narration-transcript'), expected[0]);
		if (damage === 'conflicting-source-digest' || damage === 'conflicting-video-timing' || damage === 'descriptor-mime'
			|| damage === 'body-digest' || damage === 'corrupt-managed-pcm') {
			assert.deepEqual(actual, expected.slice(0, 1));
			assert.equal(await recipient.getMediaAssetMetadata(targetBody.storageKey), null);
			assert.deepEqual(reports, []);
			return;
		}
		if (damage === 'duplicate-reference') {
			assert.deepEqual(actual, [expected[1], expected[0]]);
			assert.deepEqual(reopened.assistanceAssets, [project.assistanceAssets[1], { ...project.assistanceAssets[0], recipeVersion: 2 }]);
			assert.deepEqual(reports, []);
			return;
		}
		assert.deepEqual(actual, expected);
		assert.deepEqual(reopened.assistanceAssets, project.assistanceAssets);
		if (damage === 'unrelated-metadata') assert.equal(sourceRebindNormalizations, entries.length);
		const republished = await runtime.exportScapeProject(reopened, recipient);
		assert.deepEqual(republished.manifest.assets.filter(({ kind }) => kind === ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1),
			exported.manifest.assets.filter(({ kind }) => kind === ASSISTANCE_TRANSCRIPT_SCAPE_KIND_V1));
		for (const { published } of entries) {
			const body = canonicalMediaContentBlob(await recipient.loadMediaAsset(published.reference.body.storageKey));
			assert.deepEqual(new Uint8Array(await body.arrayBuffer()), published.bytes);
		}
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'missing-audio-timing-sentinel'
			? [['assistanceAssets[0].sourceVideoTimingSha256', 'data-reset']] : []);
		if (damage === 'unrelated-metadata') {
			const occupied = createSoundscaperEphemeralProjectStore();
			context.after(async () => { await occupied.close(); });
			const original = entries[0]!;
			const held = createAudioSource({ id: original.source.id, sampleRate, channelCount: 1, frameCount: original.pcm.length });
			const heldWriter = await occupied.beginSourceWrite(held.storageKey, held);
			const heldPcm = new Float32Array(original.pcm.length).fill(0.75);
			await heldWriter.write([heldPcm]);
			await heldWriter.commit();
			const changed = await runtime.importScapeProject(archive, occupied, { recover: true });
			const collisionProject: unknown = changed.project;
			assert.ok(validateSoundscaperProject(collisionProject));
			const reboundClip = collisionProject.clips.find(({ id }) => id === original.clip.id);
			assert.ok(reboundClip);
			assert.notEqual(reboundClip.sourceId, original.source.id);
			const rebound = collisionProject.assistanceAssets.find(({ id }) => id === original.published.reference.id);
			assert.ok(rebound);
			assert.equal(rebound.sourceId, reboundClip.sourceId);
			assert.notEqual(rebound.body.storageKey, original.published.reference.body.storageKey);
			assert.deepEqual(collisionProject.assistanceAssets.find(({ id }) => id === entries[1]!.published.reference.id), entries[1]!.published.reference);
			const heldSamples: number[] = [];
			for await (const chunk of occupied.readSourceChunks(held.storageKey)) heldSamples.push(...chunk.channels[0]!);
			assert.deepEqual(heldSamples, [...heldPcm]);
		}
	});
}

async function corruptAssetBody(archive: Blob, target: string, offset: number): Promise<Blob> {
	const reader = new ZipReader(new BlobReader(archive), { useWebWorkers: false });
	const writer = new ZipWriter(new BlobWriter(), { zip64: true, useWebWorkers: false, level: 0 });
	try {
		for (const entry of await reader.getEntries()) {
			assert.ok(!entry.directory);
			let body = await entry.getData(new BlobWriter());
			if (entry.filename === target) {
				const altered = new Uint8Array(await body.arrayBuffer());
				altered[offset] = altered[offset]! ^ 1;
				body = new Blob([altered]);
			}
			await writer.add(entry.filename, body.stream());
		}
	} finally { await reader.close(); }
	return writer.close();
}
