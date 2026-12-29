/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveRuntimeProjectProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { clipFadeSessionCommand } from '../src/common/editor/ui/timeline/clip-fade-actions.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const SOURCE_FRAMES = 2_048;
const CLIP_COUNT = 16;
const FADE_FRAMES = 1_024;
const GUIDE_START = SOURCE_FRAMES * CLIP_COUNT;
const VOICE_PCM = createFixtureSamples(SOURCE_FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 + 4) / 128);
const GUIDE_PCM = [VOICE_PCM.map(value => value * 0.5), VOICE_PCM.map(value => value * -0.75)];

void test('reopened selected clip fades share one project draft across the complete gesture', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const recording = createAudioSource({ id: 'voice-pcm', sampleRate: SAMPLE_RATE, frameCount: SOURCE_FRAMES, channelCount: 1 });
	const guideSource = createAudioSource({ id: 'guide-pcm', sampleRate: SAMPLE_RATE, frameCount: SOURCE_FRAMES, channelCount: 2 });
	const selected = createFixtureArray(CLIP_COUNT, (index) => {
		const long = index % 2 === 0;
		const clip = createAudioClip({ id: `spoken-${String(index)}`, sourceId: recording.id,
			timelineStartFrame: index * SOURCE_FRAMES, sourceStartFrame: 8, durationFrames: long ? 1_600 : 1_152,
			fadeOutFrames: long ? 672 : 192, fadeOutShape: long ? 1 : 3 });
		return { clip, track: createAudioTrack({ id: `voice-${String(index)}`, clipIds: [clip.id] }) };
	});
	const guide = createAudioClip({ id: 'guide', sourceId: guideSource.id, timelineStartFrame: GUIDE_START, durationFrames: SOURCE_FRAMES });
	const guideTrack = createAudioTrack({ id: 'guide-track', clipIds: [guide.id] });
	const base = createSoundscaperProject({ id: 'selected-fade-draft-scape', sampleRate: SAMPLE_RATE,
		sources: [recording, guideSource], clips: [...selected.map(({ clip }) => clip), guide],
		tracks: [...selected.map(({ track }) => track), guideTrack],
		automationLanes: [{ id: 'guide-gain', address: { kind: 'strip', strip: { kind: 'track', id: guideTrack.id }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'guide-level', position: 0, value: 0.5 }], segments: [] }],
	});
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => (
		edge.source.kind === 'track' && edge.source.id === guideTrack.id ? { ...edge, channelMap: [1, 0] } : edge
	)) } });
	await fixture.open(project, new Map([[recording.id, [VOICE_PCM]], [guideSource.id, GUIDE_PCM]]));
	await controller.actions.preferences.update({ editing: { applyMicrofadesToNewClips: true } });
	const clipIds = selected.map(({ clip }) => clip.id);
	const trackIds = selected.map(({ track }) => track.id);
	await controller.actions.timeline.setExactSelection(0, GUIDE_START, { clipIds, trackIds });
	const opening = clipboardProject(controller.project);
	assert.deepEqual(opening.selection.clipIds, clipIds);
	const projected = resolveRuntimeProjectProjection(opening);
	const fadeTargets = projected.clips.filter(clip => clipIds.includes(clip.id));
	const original = fadeTargets[0];
	assert.ok(original);
	const command = clipFadeSessionCommand({ clipId: original.id, original, fadeTargets }, projected,
		SAMPLE_RATE, { kind: 'length', edge: 'in', frames: FADE_FRAMES });
	assert.equal(command?.commands.length, CLIP_COUNT);
	assert.ok(command);
	const beforeRender = await fixture.render(GUIDE_START + SOURCE_FRAMES);
	const beforeHistory = controller.getSnapshot().history.undoEntries.length;
	const clone = structuredClone;
	let drafts = 0;
	const measured = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (value && typeof value === 'object' && Object.getOwnPropertyDescriptor(value, 'id')?.value === project.id
			&& new Error().stack?.includes('at prepareInheritedCommandDraft')) drafts++;
		return clone(value, options);
	});
	const mapSet = Map.prototype.set;
	const knownClips = new Set([...clipIds, guide.id]);
	let microfadeEntries = 0;
	const observedMicrofades = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && knownClips.has(key)
			&& new Error().stack?.includes('at withSoundscaperDefaultMicrofades')) microfadeEntries++;
		return mapSet.call(this, key, value);
	});
	try { await controller.actions.edit.commit(command); }
	finally { measured.mock.restore(); }
	const changed = clipboardProject(controller.project);
	assert.equal(changed.revision, opening.revision + 1);
	assert.equal(controller.getSnapshot().history.undoEntries.length, beforeHistory + 1);
	assert.deepEqual(changed.clips, opening.clips.map((clip, index) => index < CLIP_COUNT ? {
		...clip, fadeInFrames: FADE_FRAMES, fadeInShape: 2, fadeOutFrames: index % 2 === 0 ? 576 : 128,
	} : clip));
	assert.deepEqual(changed.tracks, opening.tracks);
	assert.deepEqual(changed.mixer, opening.mixer);
	assert.deepEqual(changed.automationLanes, opening.automationLanes);
	const afterRender = await fixture.render(GUIDE_START + SOURCE_FRAMES);
	assert.ok(Math.abs(beforeRender[0]![0]!) > 0);
	assert.equal(afterRender[0]![0], 0);
	assertPcmChannelsEqual(afterRender.map(pcm => pcm.subarray(GUIDE_START)), beforeRender.map(pcm => pcm.subarray(GUIDE_START)), 'unaffected routed guide');
	assertPcmChannelsEqual(await readCustodyPcm(store, recording), [VOICE_PCM], 'original recorded samples');
	assertPcmChannelsEqual(await readCustodyPcm(store, guideSource), GUIDE_PCM, 'original guide samples');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).clips, opening.clips);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).clips, changed.clips);
	await controller.actions.edit.undo();
	try { await controller.actions.track.update(guideTrack.id, { name: 'Guide renamed' }); }
	finally { observedMicrofades.mock.restore(); }
	assert.equal(clipboardProject(controller.project).tracks.find(track => track.id === guideTrack.id)?.name, 'Guide renamed');
	assertPcmChannelsEqual(await fixture.render(GUIDE_START + SOURCE_FRAMES), beforeRender, 'track rename keeps the original mix');

	const refuse = async (rejected: Parameters<typeof controller.actions.edit.commit>[0], error: RegExp) => {
		const before = clipboardProject(controller.project);
		const history = controller.getSnapshot().history.undoEntries.length;
		await assert.rejects(async () => { await controller.actions.edit.commit(rejected); }, error);
		assert.deepEqual(clipboardProject(controller.project), before);
		assert.equal(controller.getSnapshot().history.undoEntries.length, history);
	};
	const lastClip = clipIds.at(-1)!;
	await refuse({ type: 'batch', commands: [
		...command.commands,
		{ type: 'clip/update', clipId: lastClip, changes: { fadeInFrames: SOURCE_FRAMES + 1 } },
	] }, /fade|duration/iu);
	await controller.actions.track.update(trackIds.at(-1)!, { locked: true });
	await refuse(command, /locked/iu);
	assert.equal(drafts, 1, 'a fade gesture should prepare the detached project once');
	assert.equal(microfadeEntries, 0, 'fade controls and track renames cannot expose a new audio edge');
});
