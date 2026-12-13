/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAssistanceTtsScriptBodyPublicationV1 } from '../src/common/editor/assistance/tts-script-body-publication-v1.ts';
import { ASSISTANCE_TTS_SCRIPT_SCAPE_ENCODING_V1, ASSISTANCE_TTS_SCRIPT_SCAPE_KIND_V1 } from '../src/common/editor/assistance/tts-script-scape-asset-extension-v1.ts';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperAudioFreezeActions } from '../src/soundscaper/editor-audio-track-freeze-actions.ts';
import { renderFreezeBody } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';

void test('initial Track Freeze inventories saved legacy speech receipts once', async context => {
	const { controller, store, native, playback } = await audioRenderCustody(context);
	const frames = 64;
	const receipts = 64;
	const clipCount = 16;
	const generate = (index: number) => Float32Array.from({ length: frames }, (_, frame) => ((frame + index) % 31 - 15) / 32);
	const sources = Array.from({ length: receipts }, (_, index) => {
		const wav = encodeWav([generate(index)], { sampleRate: 24_000, bitDepth: 16, dither: false });
		return createAudioSource({ id: `speech-${String(index)}`, frameCount: frames, sampleRate: 24_000,
			originalSampleRate: 24_000, channelCount: 1, mimeType: 'audio/wav', byteLength: wav.length, contentSha256: digestBytes(wav) });
	});
	const scripts = sources.map(source => createAssistanceTtsScriptBodyPublicationV1({
		assetId: `freeze-wave-${source.id}`, text: `Reviewed ${source.id}`, language: 'a', voiceId: 'af_heart', speed: 1,
		source: { sourceId: source.id, sourceSha256: source.contentSha256, sourceStartFrame: 0, sourceEndFrame: frames },
		model: { modelId: 'kokoro-82m-v1.0', modelVersion: '1.0.0', artifactSha256s: ['a'.repeat(64)] },
		recipe: { id: 'kokoro-text-to-speech', version: 1 },
	}));
	for (const [index, source] of sources.entries()) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([generate(index)]);
		await writer.commit();
		const { bytes, reference: { body } } = scripts[index]!;
		await store.writeMediaAsset(body.storageKey, new Blob([bytes], { type: body.mimeType }), {
			name: `${body.sha256}.json`, mimeType: body.mimeType, kind: ASSISTANCE_TTS_SCRIPT_SCAPE_KIND_V1,
			encoding: ASSISTANCE_TTS_SCRIPT_SCAPE_ENCODING_V1,
		});
	}
	const clips = sources.map(({ id }, index) => createAudioClip({ id: `${id}-clip`, sourceId: id,
		timelineStartFrame: index * frames * 2, sourceDurationFrames: frames, durationFrames: frames * 2 }));
	const track = createAudioTrack({ id: 'voice', clipIds: clips.slice(0, clipCount).map(({ id }) => id) });
	const original = createSoundscaperProject({ id: 'freeze-input-wave-index', sampleRate: 48_000,
		sources, clips: clips.slice(0, clipCount), tracks: [track], projectBin: { clips: clips.slice(clipCount) },
		assistanceAssets: scripts.map(({ reference }) => reference).reverse(),
	});
	await store.saveProject(original);
	await controller.actions.project.openById(original.id);
	const reopened = clipboardProject(controller.project);
	assert.deepEqual(reopened.assistanceAssets, original.assistanceAssets);
	const expected = await renderFreezeBody(store, controller, native.createEngine, {
		project: reopened, trackId: track.id, sampleRate: 48_000, renderStartFrame: 0, renderFrameCount: frames * 2 * clipCount,
	});
	const iterator = Array.prototype[Symbol.iterator];
	let inspectedReceipts = 0;
	const freeze = createSoundscaperAudioFreezeActions({ store, playback }, controller, { createRenderEngine: native.createEngine,
		prepareTimePitchCaches: (snapshot, signal) => controller.prepareCommittedTimePitchCaches(snapshot, signal) });
	Array.prototype[Symbol.iterator] = new Proxy(iterator, {
		apply(target, receiver: unknown, args: unknown[]) {
			const first: unknown = Array.isArray(receiver) ? receiver[0] : null;
			if (Array.isArray(receiver) && receiver.length === receipts && first && typeof first === 'object'
				&& 'id' in first && first.id === scripts.at(-1)?.reference.id
				&& new Error().stack?.includes('at legacyRecoveryModelWaveBitDepth')) {
				return (function* () {
					for (const value of iterator.call(receiver as unknown[]) as ArrayIterator<unknown>) {
						inspectedReceipts++;
						yield value;
					}
				})();
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try { await freeze.actions.freeze(track.id); }
	finally { Array.prototype[Symbol.iterator] = iterator; await freeze.dispose(); }
	const published = clipboardProject(controller.project);
	const frozen = published.tracks.find(({ id }) => id === track.id);
	assert.ok(frozen?.type === 'audio');
	assert.equal(playback.getFreezeStatus(published, track.id), 'fresh');
	const { derivedSourceId } = normalizeAudioTrackFreezeV1(frozen.audioFreeze);
	const derived = published.sources.find(({ id }) => id === derivedSourceId);
	assert.ok(derived?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, derived), expected.body.channels, 'verified Freeze render');
	assert.deepEqual(published.assistanceAssets, reopened.assistanceAssets);
	const first = sources[0]!;
	assertPcmChannelsEqual(await readCustodyPcm(store, first), [generate(0)], 'original legacy PCM');
	const changedOwner = { ...reopened, assistanceAssets: Object.freeze(reopened.assistanceAssets.slice(0, -1)) };
	await assert.rejects(playback.hashSourceContent(reopened.id, first, undefined, changedOwner), /does not match its project digest/u);
	const editable = { ...scripts[0]!.reference };
	const editableOwner = { ...reopened, assistanceAssets: Object.freeze([editable]) };
	assert.equal(await playback.hashSourceContent(reopened.id, first, undefined, editableOwner), first.contentSha256);
	editable.sourceSha256 = 'f'.repeat(64);
	await assert.rejects(playback.hashSourceContent(reopened.id, first, undefined, editableOwner), /does not match its project digest/u);
	const second = sources[1]!;
	editable.sourceId = second.id;
	editable.sourceSha256 = second.contentSha256;
	assert.equal(await playback.hashSourceContent(reopened.id, second, undefined, editableOwner), second.contentSha256);
	const replaceable = { ...first, storageKey: 'standalone-wave-custody' };
	const saved = await store.beginSourceWrite(replaceable.storageKey, replaceable);
	await saved.write([generate(0)]);
	const generation = await saved.commit();
	assert.ok(typeof generation.sourceToken === 'string');
	assert.equal(await playback.hashSourceContent(reopened.id, replaceable, undefined, reopened), first.contentSha256);
	const replacement = await store.beginSourceWrite(replaceable.storageKey, replaceable);
	await replacement.write([generate(1)]);
	await replacement.commit({}, { ifAbsent: false, expectedSourceToken: generation.sourceToken });
	await assert.rejects(playback.hashSourceContent(reopened.id, replaceable, undefined, reopened), /does not match its project digest/u);
	context.diagnostic(`${String(inspectedReceipts)} full-inventory receipt visits while freezing ${String(clipCount)} original sources`);
	assert.equal(inspectedReceipts, receipts);
});
