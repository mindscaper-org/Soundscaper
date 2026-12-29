/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const CHUNK_FRAMES = 32;
const VOICE = createFixtureSamples(96, (frame) => frame === 0 ? -0 : 0.5);
const GUIDE = createFixtureSamples(96, (frame) => frame === 0 ? -0 : 0.25);

for (const damage of ['unrelated-metadata', 'missing-kind', 'missing-kind-and-frame-count', 'explicit-kind',
	'missing-digest', 'wrong-digest', 'bad-pcm', 'bad-framing', 'missing-kind-and-frame-count-with-bad-framing',
	'wrong-geometry', 'null-frame-count', 'duplicate-source', 'competing-owner', 'external-descriptor-only'] as const) {
	void test(`A real Recover Copy keeps the verified audio source after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const { archive, store, controller, render } = await audioRenderCustody(context);
		const missingFrameCount = damage === 'missing-kind-and-frame-count' || damage === 'missing-kind-and-frame-count-with-bad-framing';
		const voicePcm = missingFrameCount ? Float32Array.of(...VOICE, -0, -0.75, 0.125) : VOICE;
		const originalVoice = source('dialogue', voicePcm);
		const external = damage === 'external-descriptor-only';
		const wav = external ? encodeWav([voicePcm], { sampleRate: SAMPLE_RATE, float: true, bitDepth: 32, dither: false }) : null;
		const voice = wav ? attachExternalMedia(originalVoice, { reference: 'camera-dialogue.wav', byteLength: wav.byteLength,
			sha256: digestBytes(wav), decodeSampleRate: SAMPLE_RATE }, 'audio') : originalVoice;
		const guide = source('guide', GUIDE);
		for (const [media, pcm] of [[voice, voicePcm], [guide, GUIDE]] as const) {
			const writer = await sender.beginSourceWrite(media.storageKey, media);
			for (let start = 0; start < pcm.length; start += CHUNK_FRAMES) await writer.write([pcm.subarray(start, start + CHUNK_FRAMES)]);
			await writer.commit();
		}
		const dialogueClip = createAudioClip({ id: 'dialogue-clip', sourceId: voice.id, durationFrames: voicePcm.length });
		const guideClip = createAudioClip({ id: 'guide-clip', sourceId: guide.id, timelineStartFrame: 128, durationFrames: GUIDE.length });
		const project = createSoundscaperProject({ id: 'recover-missing-audio-source-kind', sampleRate: SAMPLE_RATE,
			sources: [voice, guide], clips: [dialogueClip, guideClip], tracks: [
				createAudioTrack({ id: 'dialogue-track', clipIds: [dialogueClip.id], gain: 0.75, locked: true }),
				createAudioTrack({ id: 'guide-track', clipIds: [guideClip.id] }),
			] });
		const exported = await archive.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const voiceAsset = exported.manifest.assets.find(asset => asset.sourceId === voice.id);
		assert.ok(voiceAsset);
		assert.equal(voiceAsset.encoding, external ? 'external-file-v1' : 'audio-f32le-chunks-v1');
		const badFraming = damage === 'bad-framing' || damage === 'missing-kind-and-frame-count-with-bad-framing';
		const damagedPcm = damage === 'bad-pcm' || badFraming
			? unzipSync(new Uint8Array(await exported.blob.arrayBuffer()))[voiceAsset.entry] : undefined;
		if (damagedPcm) {
			if (badFraming) new DataView(damagedPcm.buffer, damagedPcm.byteOffset).setUint32(0, CHUNK_FRAMES - 1, true);
			else damagedPcm[4] = damagedPcm[4]! ^ 1;
		}
		const changedDigest = badFraming && damagedPcm ? digestBytes(damagedPcm) : null;
		let input = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: Record<string, unknown>[]; metadata: Record<string, unknown>; tracks: { clipIds: string[] }[] };
			const saved = raw.sources[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-kind') saved.kind = 'video';
			else {
				delete saved.kind;
				if (missingFrameCount) delete saved.frameCount;
				if (damage === 'null-frame-count') saved.frameCount = null;
				if (damage === 'missing-digest') delete saved.contentSha256;
				if (damage === 'wrong-digest') saved.contentSha256 = guide.contentSha256;
				if (damage === 'wrong-geometry') saved.frameCount = VOICE.length + 1;
				if (damage === 'duplicate-source') raw.sources.push({ ...saved, name: 'Conflicting source' });
				if (damage === 'competing-owner') raw.tracks[1]!.clipIds.push(dialogueClip.id);
				if (changedDigest) saved.contentSha256 = changedDigest;
			}
		});
		if (changedDigest) input = await rewriteScapeManifest(input, (manifest: unknown) => {
			const assets = (manifest as { assets: { sourceId: string; sha256: string }[] }).assets;
			assets.find(asset => asset.sourceId === voice.id)!.sha256 = changedDigest;
		});
		if (damagedPcm) {
			const entries = unzipSync(new Uint8Array(await input.arrayBuffer()));
			entries[voiceAsset.entry] = damagedPcm;
			input = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))]);
		}
		const result = await archive.importScapeProject(input, store, { recover: true,
			resolveExternalMedia: () => assert.fail('A descriptor alone cannot establish the missing source kind.') });
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const keepsVoice = damage === 'unrelated-metadata' || damage === 'missing-kind' || damage === 'missing-kind-and-frame-count';
		assert.deepEqual(reopened.sources, keepsVoice ? project.sources : [guide]);
		assert.deepEqual(reopened.clips, keepsVoice ? project.clips : [guideClip]);
		assert.deepEqual(reopened.tracks[1], project.tracks[1]);
		assertPcmChannelsEqual(await readCustodyPcm(store, guide), [GUIDE], 'the independent source');
		if (keepsVoice) {
			assert.deepEqual(reopened.tracks, project.tracks);
			assertPcmChannelsEqual(await readCustodyPcm(store, originalVoice), [voicePcm], 'the recovered signed-zero source');
		}
		const repairs = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(change => /\.(kind|frameCount)$/u.test(change.path)) ?? [];
		const expectedRepairs = [];
		if (damage === 'missing-kind' || damage === 'missing-kind-and-frame-count') expectedRepairs.push(['sources[0].kind', 'data-reset']);
		if (damage === 'missing-kind-and-frame-count') expectedRepairs.push(['sources[0].frameCount', 'data-reset']);
		assert.deepEqual(repairs.map(({ path, reasonCode }) => [path, reasonCode]), expectedRepairs);
		await controller.actions.project.open(reopened);
		const output = await render(224);
		for (const channel of output) {
			assert.ok(channel[160]! > 0.1, 'the independent guide remains audible');
			if (keepsVoice) assert.ok(channel[48]! > 0.2, 'the recovered original dialogue is audible');
			else assert.equal(channel[48], 0, 'unverified or contradictory media remains absent');
		}
	});
}

function source(id: string, pcm: Float32Array) {
	return createAudioSource({ id, sampleRate: SAMPLE_RATE, chunkFrames: CHUNK_FRAMES, frameCount: pcm.length, channelCount: 1,
		contentSha256: independentlyHashPcm([pcm], CHUNK_FRAMES) });
}
