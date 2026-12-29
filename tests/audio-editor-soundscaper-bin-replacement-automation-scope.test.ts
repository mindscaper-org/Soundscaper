/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { routeRippleProject } from './helpers/next-route-ripple-project.ts';
import { createAudioClip, createAudioSource } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { COPY, createAudioEditorController, createMemoryEngine, createProjectStore } from './helpers/audio-editor-controller-harness.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';
type Options = NonNullable<Parameters<typeof createAudioEditorController>[1]>;
for (const mode of ['contract-gaps', 'keep-spacing'] as const) void test(`Project Bin replacement resolves only the automation timing it changes (${mode})`, async context => {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const archiveRuntime = createSoundscaperScapeNativeRuntime();
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: context.name });
	const { project: base, source } = routeRippleProject();
	const first = base.clips.find(clip => clip.id === 'first'); assert.ok(first);
	const guideSource = createAudioSource({ id: 'unaffected-guide', frameCount: 96, sampleRate: 48_000, channelCount: 1 });
	const guides = createFixtureArray(64, (index) => createAudioClip({
		id: `guide-${index}`, sourceId: guideSource.id, anchor: 'musical', musicalStartBeat: { num: index, den: 8 }, durationFrames: 96,
	}));
	const project = createSoundscaperProject({ ...base, sources: [...base.sources, guideSource],
		clips: [...base.clips.filter(clip => clip.id !== 'other-clip'), ...guides],
		tracks: base.tracks.map(track => track.id === 'other' ? { ...track, clipIds: guides.map(({ id }) => id) } : track),
		projectBin: { clips: [{ ...first, id: 'bin', binItemId: 'bin' }] },
	});
	const writer = await store.beginSourceWrite(source.storageKey, source);
	await writer.write([new Float32Array(source.frameCount).fill(.25)]); await writer.commit();
	const guidePcm = createFixtureSamples(guideSource.frameCount, (index) => index === 0 ? -0 : (index % 13 - 6) / 8);
	const guideWriter = await store.beginSourceWrite(guideSource.storageKey, guideSource);
	await guideWriter.write([guidePcm]); await guideWriter.commit();
	const archive = await archiveRuntime.exportScapeProject(project, store); assert.ok(archive.blob instanceof Blob);
	const controller = createAudioEditorController(null, { headless: true, productId: 'soundscaper', locale: 'en', copy: COPY, store,
		projectRuntime: runtime, sessionController: runtime.createSessionController(), scapeProjectRuntime: archiveRuntime,
		engine: createMemoryEngine() as unknown as Options['engine'], ffmpeg: createMemoryFfmpeg() as unknown as Options['ffmpeg'] });
	context.after(async () => { await controller.dispose(); }); await controller.ready;
	await controller.actions.project.openScapeFile(new File([archive.blob], 'Replace.sscape'), () => 'copy');
	assert.equal(controller.getSnapshot().readOnly, false);
	const opened: unknown = controller.project; assert.ok(validateSoundscaperProject(opened));
	const samples = new Float32Array(24_000).fill(.5);
	const bytes = Uint8Array.from(encodeWav([samples], { sampleRate: 48_000, bitDepth: 16, dither: false }));
	const replacement = await controller.actions.projectBin.prepareReplacement('bin', new File([bytes], 'Short.wav', { type: 'audio/wav' }));
	assert.ok(replacement); assert.equal(replacement.requiresChoice, true);
	const freeze = Object.freeze;
	const set = Map.prototype.set;
	let guideProjections = 0;
	let voiceProjections = 0;
	let guideOwners = 0;
	let voiceOwners = 0;
	const measured = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'coordinateDomain' in value && value.coordinateDomain === 'resolved-samples'
			&& 'id' in value && typeof value.id === 'string') {
			const stack = new Error().stack ?? '';
			if (stack.includes('at binReplacementPlan')) {
				if (value.id.startsWith('guide-')) ++guideProjections;
				if (value.id === 'first' || value.id === 'later') ++voiceProjections;
			}
		}
		return freeze(value);
	});
	const owners = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && (key.startsWith('guide-') || key === 'first' || key === 'later')) {
			const stack = new Error().stack ?? '';
			if (stack.includes('at trackOwnership') && stack.includes('at binReplacementPlan')) {
				if (key.startsWith('guide-')) ++guideOwners;
				else ++voiceOwners;
			}
		}
		return set.call(this, key, value);
	});
	try { controller.actions.projectBin.applyReplacement(replacement.token, mode); }
	finally { owners.mock.restore(); measured.mock.restore(); }
	const result: unknown = controller.project; assert.ok(validateSoundscaperProject(result));
	const expectedFrame = mode === 'contract-gaps' ? 168_000 : 192_000;
	assert.equal(result.clips.find(clip => clip.id === 'later')?.timelineStartFrame, expectedFrame);
	assert.equal(result.automationLanes.find(lane => lane.id === 'voice-output')?.points.find(point => point.id === 'voice-later')?.position, expectedFrame);
	const before = project.automationLanes.find(lane => lane.id === 'master-gain');
	assert.deepEqual(result.automationLanes.find(lane => lane.id === 'master-gain'), before, 'per-track gap closure leaves programme automation fixed');
	assert.deepEqual(result.automationLanes.find(lane => lane.id === 'other-output'), opened.automationLanes.find(lane => lane.id === 'other-output'));
	assert.deepEqual(result.clips.filter(clip => clip.sourceId === guideSource.id), opened.clips.filter(clip => clip.sourceId === guideSource.id));
	assertPcmChannelsEqual(await readCustodyPcm(store, guideSource), [guidePcm], 'unchanged guide');
	const later = result.clips.find(clip => clip.id === 'later');
	const newSource = result.sources.find(candidate => candidate.id === later?.sourceId);
	assert.ok(newSource?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(store, newSource), [samples], 'new voice PCM');
	controller.actions.edit.undo();
	assert.deepEqual(controller.project?.clips, opened.clips);
	assert.deepEqual(controller.project?.automationLanes, opened.automationLanes);
	controller.actions.edit.redo();
	assert.deepEqual(controller.project?.clips, result.clips);
	assert.deepEqual(controller.project?.automationLanes, result.automationLanes);
	assert.equal(voiceProjections, mode === 'contract-gaps' ? 4 : 0);
	assert.equal(guideProjections, 0, 'replacement automation should resolve only the edited media');
	context.diagnostic(`Clip ownership records indexed by replacement automation: ${String(voiceOwners)} affected, ${String(guideOwners)} unrelated`);
	assert.equal(voiceOwners, mode === 'contract-gaps' ? 2 : 0);
	assert.equal(guideOwners, 0, 'replacement automation indexes only owners of the affected media');
});
