/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createTextToSpeechProjectPort } from '../src/common/editor/controller/assistance/local-assistance-text-to-speech-project-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { canonicalMediaContentBlob, digestMediaContent } from '../src/common/media/content-digest.ts';
import {
	createSoundscaperProjectHistory, executeSoundscaperProjectCommand, redoSoundscaperProjectCommand, undoSoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-history.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

const GUIDE_FRAMES = 128;
const GUIDE_PCM = createFixtureSamples(GUIDE_FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 11) / 32);
const SPEECH_PCM = createFixtureSamples(1_024, (frame) => (frame % 15 - 7) / 32);
const SCRIPT = Object.freeze({ text: 'Fade under the next scene.', language: 'a', voiceId: 'af_heart', speed: 1 });
const NOW = '2026-10-24T10:00:00.000Z';
const PLAYHEAD = 16_384;

void test('reviewed speech keeps one detached acceptance draft in a reopened timeline', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const guide = createAudioSource({ id: 'guide-voice', sampleRate: 48_000, frameCount: GUIDE_FRAMES, channelCount: 1 });
	const clips = createFixtureArray(64, (index) => createAudioClip({ id: `guide-${index}`,
		sourceId: guide.id, timelineStartFrame: index * GUIDE_FRAMES, durationFrames: GUIDE_FRAMES }));
	const track = createAudioTrack({ id: 'guide-track', clipIds: clips.map(({ id }) => id) });
	const writer = await store.beginSourceWrite(guide.storageKey, guide);
	await writer.write([GUIDE_PCM]);
	await writer.commit();
	const opening = createSoundscaperProject({ id: 'reviewed-speech-custody', sampleRate: 48_000,
		sources: [guide], clips, tracks: [track] });
	await store.saveProject(opening);
	const reopened: unknown = await store.loadProject(opening.id);
	assert.ok(validateSoundscaperProject(reopened));
	let history = createSoundscaperProjectHistory(reopened);
	const before = history.present;
	let selectedClip: string | null = null;
	let publishedCommand: unknown;
	let acceptedDraftClones = 0;
	let next = 0;
	const port = createTextToSpeechProjectPort({
		getProject: () => history.present, getSelectedClipId: () => selectedClip, getPlayheadFrame: () => PLAYHEAD,
		createId: prefix => `${prefix}-${++next}`, preflightStorage: () => Promise.resolve(), store,
		commit(command) {
			publishedCommand = command;
			const clone = globalThis.structuredClone;
			const observeClone: typeof structuredClone = (value, options) => {
				if (hasUnboundSpeechDraft(value, opening.id, before.revision + 1)) acceptedDraftClones += 1;
				return clone(value, options);
			};
			const mock = context.mock.method(globalThis, 'structuredClone', observeClone);
			try { history = executeSoundscaperProjectCommand(history, command, { now: NOW, playheadFrame: PLAYHEAD }); }
			finally { mock.mock.restore(); }
		},
	});
	assert.equal(await port.loadInitial(), null);
	await port.accept({ audio: new Blob([Uint8Array.from(encodeWav([SPEECH_PCM], { sampleRate: 24_000, float: true }))], { type: 'audio/wav' }),
		request: SCRIPT, modelId: 'kokoro-82m-v1.0', modelVersion: '1.0.0', artifactSha256s: ['a'.repeat(64)] });
	const accepted = history.present;
	assert.equal(accepted.revision, before.revision + 1);
	assert.equal(history.undoStack.length, 1);
	assert.deepEqual(accepted.clips.slice(0, clips.length), before.clips);
	assert.notEqual(accepted.tracks[0], before.tracks[0]);
	assert.notEqual(accepted.clips[0], before.clips[0]);
	const speech = accepted.sources.find(source => source.id !== guide.id);
	assert.ok(speech?.kind === 'audio');
	const speechClip = accepted.clips.find(clip => clip.sourceId === speech.id);
	assert.ok(speechClip?.kind === 'audio');
	assert.equal(speechClip.timelineStartFrame, PLAYHEAD);
	assert.equal(speechClip.durationFrames, 2 * SPEECH_PCM.length);
	const [script] = accepted.assistanceAssets;
	assert.ok(script?.kind === 'tts-script-v1');
	assert.equal(script.sourceId, speech.id);
	assert.equal(script.sourceSha256, speech.contentSha256);
	assert.throws(() => executeSoundscaperProjectCommand(history, publishedCommand, { now: NOW }), /expected assistance asset reference is stale/u);
	history = undoSoundscaperProjectCommand(history, { now: NOW });
	assert.deepEqual(history.present.assistanceAssets, []);
	assert.deepEqual(history.present.clips, before.clips);
	history = redoSoundscaperProjectCommand(history, { now: NOW });
	assert.deepEqual(history.present.assistanceAssets, [script]);
	assert.deepEqual(history.present.clips, accepted.clips);
	await store.saveProject(history.present);
	const saved: unknown = await store.loadProject(accepted.id);
	assert.ok(validateSoundscaperProject(saved));
	assert.deepEqual(saved.clips, accepted.clips);
	assert.deepEqual(saved.assistanceAssets, [script]);
	history = createSoundscaperProjectHistory(saved);
	selectedClip = speechClip.id;
	assert.deepEqual(await port.loadInitial(), SCRIPT);
	const scriptBody = canonicalMediaContentBlob(await store.loadMediaAsset(script.body.storageKey));
	assert.equal(await digestMediaContent(scriptBody), script.body.sha256);
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), [GUIDE_PCM], 'guide PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, speech), [SPEECH_PCM], 'generated speech PCM');
	assert.equal(acceptedDraftClones, 0, 'the completed inherited speech draft already owns detached contents');
});

function hasUnboundSpeechDraft(value: unknown, projectId: string, revision: number): boolean {
	return isObjectValue(value) && 'id' in value && value.id === projectId
		&& 'revision' in value && value.revision === revision
		&& 'assistanceAssets' in value && Array.isArray(value.assistanceAssets) && value.assistanceAssets.length === 0;
}
