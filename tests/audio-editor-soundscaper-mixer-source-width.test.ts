/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { projectSoundscaperMixerChannelMaps } from '../src/soundscaper/editor-mixer-channel-maps.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('mono track routes do not scan the source inventory for playback widths', () => {
	const source = createAudioSource({ id: 'mixer-voice-source', channelCount: 1, frameCount: 160, sampleRate: 48_000 });
	const clip = createAudioClip({ id: 'mixer-voice-clip', sourceId: source.id, durationFrames: 160 });
	const track = createAudioTrack({ id: 'mixer-voice-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'mixer-mono-widths', sources: [source], clips: [clip], tracks: [track] });
	const assignment = project.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === track.id);
	assert.ok(assignment);
	assert.deepEqual(assignment.channelMap, [0, 0]);
	assert.ok(project.mixer.edges.some(edge => edge.source.kind === 'master' && edge.channelMap.includes(1)));

	let reads = 0;
	const observed = { ...project, sources: project.sources.map(entry => new Proxy(entry, {
		get(target, key, receiver) {
			if (key === 'channelCount') reads += 1;
			return Reflect.get(target, key, receiver);
		},
	})) };
	assert.equal(projectSoundscaperMixerChannelMaps(observed), observed);
	assert.equal(reads, 0);

	const withStereoAssignment = (enabled: boolean) => ({
		...observed,
		mixer: { ...observed.mixer, edges: observed.mixer.edges.map(edge => edge.id === assignment.id
			? { ...edge, enabled, channelMap: [0, 1] } : edge) },
	});
	const disabled = withStereoAssignment(false);
	assert.equal(projectSoundscaperMixerChannelMaps(disabled), disabled);
	assert.equal(reads, 0);

	const active = withStereoAssignment(true);
	const projected = projectSoundscaperMixerChannelMaps(active);
	assert.equal(reads, 1);
	assert.deepEqual(projected.mixer.edges.find(edge => edge.id === assignment.id)?.channelMap, [0, -1]);
	assert.deepEqual(active.mixer.edges.find(edge => edge.id === assignment.id)?.channelMap, [0, 1]);
});

void test('changing a reopened mixer assignment derives widths only from the routed track', async context => {
	const frames = 96;
	const rate = 48_000;
	const { controller, open, render, store } = await audioRenderCustody(context);
	const source = createAudioSource({ id: 'foreground-speech', sampleRate: rate, frameCount: frames, channelCount: 1 });
	const guideSource = createAudioSource({ id: 'independent-guide', sampleRate: rate, frameCount: frames, channelCount: 2 });
	const voiceClip = createAudioClip({ id: 'voice-line', sourceId: source.id, durationFrames: frames });
	const voice = createAudioTrack({ id: 'dialogue', clipIds: [voiceClip.id] });
	const guides = createFixtureArray(32, (index) => {
		const clip = createAudioClip({ id: `guide-clip-${String(index)}`, sourceId: guideSource.id,
			timelineStartFrame: (index + 1) * frames, durationFrames: frames });
		return { clip, track: createAudioTrack({ id: `guide-track-${String(index)}`, clipIds: [clip.id] }) };
	});
	const base = createSoundscaperProject({ id: 'reopened-route-width', sampleRate: rate, sources: [source, guideSource],
		metadata: { comments: 'Recorder note. '.repeat(2_000) },
		clips: [voiceClip, ...guides.map(({ clip }) => clip)], tracks: [voice, ...guides.map(({ track }) => track)] });
	const group = 'dialogue-group';
	const withGroup = applySoundscaperProjectCommand(base, {
		type: 'mixer/bus-add', busType: 'group', bus: { id: group, name: 'Dialogue group' },
	});
	const firstGuide = guides[0]!.track.id;
	const project = createSoundscaperProject({ ...withGroup, mixer: { ...withGroup.mixer, edges: withGroup.mixer.edges.map(edge => (
		edge.source.kind === 'track' && edge.source.id === firstGuide ? { ...edge, channelMap: [1, 0] } : edge
	)) } });
	const voicePcm = createFixtureSamples(frames, (index) => index === 0 ? -0 : (index % 17 - 8) / 32);
	const guidePcm = [voicePcm.map(value => value * -0.5), voicePcm.map(value => value * 0.25)];
	await open(project, new Map([[source.id, [voicePcm]], [guideSource.id, guidePcm]]));
	const before = clipboardProject(controller.project);
	const expectedPcm = await render(frames * 2);
	await controller.actions.mixer.setRoute(voice.id, { groupId: null });
	const restated = clipboardProject(controller.project);
	assert.equal(restated.revision, before.revision, 'restating the Master assignment should create no revision');
	assert.deepEqual(restated.mixer.edges, before.mixer.edges);
	assertPcmChannelsEqual(await render(frames * 2), expectedPcm, 'restating the route preserves the opening mix');
	const unrelated = new Set([guideSource.id, ...guides.flatMap(({ clip, track }) => [clip.id, track.id])]);
	const set = Map.prototype.set;
	let unrelatedWidthEntries = 0;
	const measured = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && unrelated.has(id)) {
			const stack = new Error().stack ?? '';
			if (stack.includes('at resolveTerminalChannelWidths') && stack.includes('at updateRoute')) unrelatedWidthEntries++;
		}
		return set.call(this, id, value);
	});
	const clone = globalThis.structuredClone;
	let intermediateProjectClones = 0;
	const projectClones = context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
		if (value && typeof value === 'object' && 'id' in value && value.id === project.id && 'sources' in value
			&& new Error().stack?.includes('at applyCommandTree (')) intermediateProjectClones++;
		return clone(value, options);
	});
	const stringify = JSON.stringify;
	let comparisonBytes = 0;
	const serialization = context.mock.method(JSON, 'stringify', (...args: Parameters<typeof stringify>) => {
		const value: unknown = args[0];
		const json = stringify(...args);
		if (value && typeof value === 'object' && 'id' in value && value.id === project.id && 'sources' in value
			&& new Error().stack?.includes('at applyPreparedSoundscaperProjectFoundationCommand (')) comparisonBytes += Buffer.byteLength(json);
		return json;
	});
	try { await controller.actions.mixer.setRoute(voice.id, { groupId: group }); }
	finally { measured.mock.restore(); projectClones.mock.restore(); serialization.mock.restore(); }
	const after = clipboardProject(controller.project);
	const voiceRoutes = (edge: typeof after.mixer.edges[number]): boolean => edge.source.kind === 'track' && edge.source.id === voice.id;
	assert.deepEqual(after.mixer.edges.filter(voiceRoutes).map(({ destination, channelMap }) => [destination, channelMap]), [
		[{ kind: 'mixer-node', id: group }, [0, 0]],
	]);
	assert.deepEqual(after.mixer.edges.filter(edge => !voiceRoutes(edge)), before.mixer.edges.filter(edge => !voiceRoutes(edge)));
	assert.deepEqual(after.metadata, before.metadata);
	assertPcmChannelsEqual(await render(frames * 2), expectedPcm, 'rerouting through a unity group keeps exact dialogue and guide PCM');
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [voicePcm], 'unchanged signed-zero speech source');
	assertPcmChannelsEqual(await readCustodyPcm(store, guideSource), guidePcm, 'unchanged signed-zero guide source');
	await assert.rejects(async () => { await controller.actions.mixer.setRoute(voice.id, { groupId: 'missing-group' }); }, /unknown group mixer node/iu);
	await assert.rejects(async () => { await controller.actions.mixer.setRoute(firstGuide, { groupId: group }); }, /advanced assignment edges/iu);
	assert.deepEqual(clipboardProject(controller.project), after);
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, before.mixer);
	await controller.actions.edit.redo();
	assert.deepEqual(clipboardProject(controller.project).mixer, after.mixer);
	assert.equal(unrelatedWidthEntries, 0, 'a mixer assignment does not need unrelated track, clip, or source widths');
	assert.equal(intermediateProjectClones, 0, 'changing the assignment should defer document cloning to publication');
	assert.equal(comparisonBytes, 0, 'a changed mixer graph establishes a revision without serializing the project for comparison');
});
