/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { OfflineAudioContext } from 'node-web-audio-api';
import { createExportClipProject } from '../src/common/editor/export-clips.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { buildProjectGraphV21 } from '../src/common/editor/engine/project-graph-v21.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { projectSoundscaperMixerChannelMaps } from '../src/soundscaper/editor-mixer-channel-maps.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperRenderEngine } from '../src/soundscaper/editor-render-engine.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const FRAMES = 256;
const EDGE_ID = 'authored-voice-order';
const AUTHORED_MAP = [1, 0, 3, 2, 5, 4];

void test('playback projects only the bus widths needed by enabled channel maps', async () => {
	const wide = wideProject();
	const project = createSoundscaperProject({ ...wide, mixer: { ...wide.mixer, sends: idleSends() } });
	let sendWidths = 0;
	let outputWidths = 0;
	const observed = { ...project, mixer: { ...project.mixer,
		sends: project.mixer.sends.map(strip => new Proxy(strip, { get(target, key, receiver) {
			if (key === 'channelCount') sendWidths += 1;
			return Reflect.get(target, key, receiver);
		} })),
		outputs: project.mixer.outputs.map(output => new Proxy(output, { get(target, key, receiver) {
			if (key === 'channelCount') outputWidths += 1;
			return Reflect.get(target, key, receiver);
		} })),
	} };
	assert.strictEqual(projectSoundscaperMixerChannelMaps(observed), observed);
	assert.deepEqual([sendWidths, outputWidths], [0, 0]);
	assert.deepEqual(await renderVoice(project, [0.125, 0.25, 0.375, 0.5, 0.625, 0.75]),
		[0.25, 0.125, 0.5, 0.375, 0.75, 0.625]);
	const returnEdge = {
		id: 'aux-return', kind: 'assignment' as const, source: { kind: 'mixer-node' as const, id: 'aux-0' },
		destination: { kind: 'master' as const }, position: 'post-fader' as const, level: 1,
		enabled: true, channelMap: AUTHORED_MAP,
	};
	const withSend = { ...observed, mixer: { ...observed.mixer, edges: [
		...observed.mixer.edges.map(edge => edge.id === EDGE_ID ? {
			...edge, destination: returnEdge.source, channelMap: [0, 1],
		} : edge),
		{ ...returnEdge, id: 'disabled-return', source: { kind: 'mixer-node' as const, id: 'aux-63' }, enabled: false },
		returnEdge,
	] } };
	const projected = projectSoundscaperMixerChannelMaps(withSend);
	assert.deepEqual(projected.mixer.edges.at(-1)?.channelMap, [1, 0, -1, -1, -1, -1]);
	assert.strictEqual(withSend.mixer.edges.at(-1), returnEdge);
	assert.equal(sendWidths, 1);
	assert.equal(outputWidths, 0);
	assert.deepEqual(await renderVoice(projected, [0.125, 0.25, 0.375, 0.5, 0.625, 0.75]), [0.25, 0.125, 0, 0, 0, 0]);
});

void test('stereo playback setup after Scape reopen and delivery skip terminal indexing for 64 idle sends', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const source = createAudioSource({ id: 'stereo-voice', frameCount: SAMPLE_RATE, channelCount: 2, sampleRate: SAMPLE_RATE });
	const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: SAMPLE_RATE });
	const voice = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const base = createSoundscaperProject({ id: 'reopened-track-widths', sampleRate: SAMPLE_RATE, sources: [source], clips: [clip], tracks: [voice] });
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, sends: idleSends(), edges: base.mixer.edges.map(edge => (
		edge.source.kind === 'track' && edge.source.id === voice.id ? { ...edge, channelMap: [1, 0] } : edge
	)) } });
	const left = new Float32Array(SAMPLE_RATE).fill(0.125);
	left[0] = -0;
	const pcm = [left, new Float32Array(SAMPLE_RATE).fill(0.375)];
	const set = Map.prototype.set;
	let terminalBusEntries = 0;
	let entriesAfterOpen: number;
	const observation = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && id.startsWith('aux-') && typeof value === 'number') {
			const stack = new Error().stack ?? '';
			if (stack.includes('at initializeBusWidths') && stack.includes('at projectSoundscaperMixerChannelMaps')) terminalBusEntries++;
		}
		return set.call(this, id, value);
	});
	const service = createSoundscaperPlaybackProjectService();
	let opened: SoundscaperProject;
	try {
		await fixture.open(project, new Map([[source.id, pcm]]));
		opened = clipboardProject(controller.project);
		entriesAfterOpen = terminalBusEntries;
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		assert.deepEqual(service.projectForAudioRenderedFallbackDelivery(opened).project.mixer, opened.mixer);
		assert.deepEqual(service.projectForVideoRenderedFallbackDelivery(opened).project.mixer, opened.mixer);
	} finally {
		observation.mock.restore();
		await controller.actions.transport.stop();
	}
	assert.deepEqual(clipboardProject(controller.project).mixer, opened.mixer);
	assert.deepEqual(await renderVoice(opened, [0.125, 0.375]), [0.375, 0.125]);
	assertPcmChannelsEqual(await readCustodyPcm(store, source), pcm, 'signed-zero stored stereo');
	assert.deepEqual([entriesAfterOpen, terminalBusEntries - entriesAfterOpen], [0, 0]);
});

for (const mappedTrackCount of [1, 2, 3]) void test(`reopened playback and delivery scope route widths for ${mappedTrackCount} mapped tracks`, async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const voice = createAudioSource({ id: 'dialogue-stereo', frameCount: FRAMES, channelCount: 2, sampleRate: SAMPLE_RATE });
	const guide = createAudioSource({ id: 'review-guide', frameCount: FRAMES, channelCount: 1, sampleRate: SAMPLE_RATE });
	const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: FRAMES });
	const guideClips = createFixtureArray(64, (index) => createAudioClip({ id: `guide-clip-${String(index)}`,
		sourceId: guide.id, timelineStartFrame: FRAMES * (index + 1), durationFrames: FRAMES,
	}));
	const base = createSoundscaperProject({ id: 'reopened-route-width-scope', sampleRate: SAMPLE_RATE,
		sources: [voice, guide], clips: [voiceClip, ...guideClips], tracks: [
			createAudioTrack({ id: 'voice', clipIds: [voiceClip.id] }),
			...guideClips.map((clip, index) => createAudioTrack({ id: `guide-track-${String(index)}`, clipIds: [clip.id] })),
		],
	});
	const mapped = new Set(['voice', ...guideClips.slice(0, mappedTrackCount - 1).map((_, index) => `guide-track-${index}`)]);
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => (
		edge.source.kind === 'track' && mapped.has(edge.source.id) ? { ...edge, channelMap: [1, 0] } : edge
	)) } });
	const projectedMixer = mappedTrackCount > 1 ? { ...project.mixer, edges: project.mixer.edges.map(edge => (
		edge.source.kind === 'track' && edge.source.id !== 'voice' && mapped.has(edge.source.id) ? { ...edge, channelMap: [-1, 0] } : edge
	)) } : project.mixer;
	const voicePcm = [new Float32Array(FRAMES).fill(0.125), new Float32Array(FRAMES).fill(0.375)];
	const guidePcm = [createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 9) / 64)];
	const set = Map.prototype.set;
	let guideWidths = 0;
	const observe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && id.startsWith('guide-track-') && !mapped.has(id) && typeof value === 'number') {
			const stack = new Error().stack ?? '';
			if (stack.includes('at resolveTerminalChannelWidths') && stack.includes('at projectSoundscaperMixerChannelMaps')) guideWidths++;
		}
		return set.call(this, id, value);
	});
	try {
		await fixture.open(project, new Map([[voice.id, voicePcm], [guide.id, guidePcm]]));
		const reopened = clipboardProject(controller.project);
		await controller.actions.transport.playPause();
		assert.equal(controller.engine.getState().state, 'playing');
		const service = createSoundscaperPlaybackProjectService();
		assert.deepEqual(service.projectForAudioRenderedFallbackDelivery(reopened).project.mixer, projectedMixer);
		assert.deepEqual(service.projectForVideoRenderedFallbackDelivery(reopened).project.mixer, projectedMixer);
	} finally {
		observe.mock.restore();
		await controller.actions.transport.stop();
	}
	const render = await fixture.render(FRAMES * 2);
	assert.deepEqual(render.map(channel => channel[FRAMES / 2]), [0.375, 0.125]);
	assert.ok(Math.abs(render[1]![FRAMES + 1]!) > 0.05, 'the independent mono guide reaches Main');
	assertPcmChannelsEqual(await readCustodyPcm(store, guide), guidePcm, 'the signed-zero guide retains PCM');
	const reopened = clipboardProject(controller.project);
	if (mappedTrackCount > 1) {
		const delivery = createSoundscaperPlaybackProjectService().projectForAudioRenderedFallbackDelivery(reopened).project;
		assert.deepEqual(await renderVoice(delivery, [0.5], false, 'guide-track-0'), [0, 0.5]);
	}
	const additionalMap = reopened.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === `guide-track-${mappedTrackCount - 1}`);
	assert.ok(additionalMap);
	const multipleMappedTracks = createSoundscaperProject({ ...reopened, mixer: { ...reopened.mixer, edges: reopened.mixer.edges.map(edge => (
		edge.id === additionalMap.id ? { ...edge, channelMap: [1, 0] } : edge
	)) } });
	const additionalProjection = createSoundscaperPlaybackProjectService().projectForPlayback(multipleMappedTracks).project;
	assert.deepEqual(additionalProjection.mixer.edges.find(({ id }) => id === additionalMap.id)?.channelMap, [-1, 0]);
	context.diagnostic(`${String(guideWidths)} unrelated track widths computed while opening, playing and planning both deliveries`);
	assert.equal(guideWidths, 0, 'unrelated mono guides need no track width projection');
});

void test('Soundscaper playback and delivery silence unavailable custom route channels without changing the saved map', async () => {
	const wide = wideProject();
	const narrow = applySoundscaperProjectCommand(wide, { type: 'batch', commands: [
		{ type: 'source/add', source: createAudioSource({ id: 'mono', frameCount: FRAMES, channelCount: 1 }) },
		{ type: 'clip/replace-source', clipId: 'voice-clip', sourceId: 'mono' },
	] });
	const service = createSoundscaperPlaybackProjectService();
	const widePlayback = service.projectForPlayback(wide).project;
	assert.equal(widePlayback, wide, 'unchanged routing reuses the admitted project');
	assert.deepEqual(await renderVoice(widePlayback, [0.125, 0.25, 0.375, 0.5, 0.625, 0.75]),
		[0.25, 0.125, 0.5, 0.375, 0.75, 0.625]);

	for (const project of [
		service.projectForPlayback(narrow).project,
		service.projectForAudioRenderedFallbackDelivery(narrow).project,
		service.projectForVideoRenderedFallbackDelivery(narrow).project,
	]) {
		assert.deepEqual(await renderVoice(project, [0.5]), [0, 0.5, 0, 0, 0, 0]);
		assert.deepEqual(await renderVoice(project, [0.5], false), [0, 0.5, 0, 0, 0, 0]);
		assert.deepEqual(project.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, [-1, 0, -1, -1, -1, -1]);
	}
	assert.deepEqual(narrow.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, AUTHORED_MAP);
	const widened = applySoundscaperProjectCommand(narrow, { type: 'clip/replace-source', clipId: 'voice-clip', sourceId: 'surround' });
	assert.equal(service.projectForPlayback(widened).project, widened);
	assert.deepEqual(widened.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, AUTHORED_MAP);
});

void test('individual clip export projects custom maps after the clip narrows its track', async () => {
	const wide = wideProject();
	const project = applySoundscaperProjectCommand(wide, { type: 'batch', commands: [
		{ type: 'source/add', source: createAudioSource({ id: 'mono', frameCount: FRAMES, channelCount: 1 }) },
		{ type: 'clip/add', trackId: 'voice', clip: createAudioClip({
			id: 'mono-clip', sourceId: 'mono', durationFrames: FRAMES, timelineStartFrame: FRAMES * 2,
		}) },
	] });
	const delivery = createSoundscaperPlaybackProjectService().projectForAudioRenderedFallbackDelivery(project).project;
	assert.equal(delivery, project, 'the full track still supports the saved route');
	const plan = createExportPlan(delivery, { mode: 'clips', format: 'wav', includeTail: false });
	assert.deepEqual(plan.outputs.map(output => output.clipId), ['voice-clip', 'mono-clip']);
	const output = plan.outputs[1];
	assert.ok(output?.range);
	const snapshot = createExportClipProject(delivery, output);
	assert.deepEqual(snapshot.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, AUTHORED_MAP);
	const sourceContext = new OfflineAudioContext(1, FRAMES, SAMPLE_RATE);
	const mono = sourceContext.createBuffer(1, FRAMES, SAMPLE_RATE);
	mono.getChannelData(0).fill(0.5);
	const engine = createSoundscaperRenderEngine({
		audioContextFactory: null,
		offlineAudioContextFactory: settings => new OfflineAudioContext(settings) as unknown as globalThis.OfflineAudioContext,
	});
	try {
		engine.loadProject(snapshot as unknown as EngineProject, new Map([['mono', mono as unknown as AudioBuffer]]));
		const audio = await engine.renderMix({
			startFrame: output.range.startFrame, endFrame: output.range.endFrame, includeTail: false,
			includeMaster: false, includeTrackPan: false,
		});
		assert.ok('getChannelData' in audio);
		assert.deepEqual(createFixtureArray(6, (index) => audio.getChannelData(index)[FRAMES - 1]), [0, 0.5, 0, 0, 0, 0]);
	} finally { await engine.dispose(); }
	assert.deepEqual(snapshot.mixer.edges.find(edge => edge.id === EDGE_ID)?.channelMap, AUTHORED_MAP);
});

function wideProject(): SoundscaperProject {
	const base = createSoundscaperProject({
		id: 'runtime-custom-map', masterChannels: 6, sampleRate: SAMPLE_RATE,
		sources: [createAudioSource({ id: 'surround', frameCount: FRAMES, channelCount: 6 })],
		clips: [createAudioClip({ id: 'voice-clip', sourceId: 'surround', durationFrames: FRAMES })],
		tracks: [createAudioTrack({ id: 'voice', pan: 1, clipIds: ['voice-clip'] })],
	});
	return applySoundscaperProjectCommand(base, {
		type: 'mixer-graph/set', expected: { ...base.mixer },
		mixer: { ...base.mixer, edges: base.mixer.edges.map(edge => edge.source.kind === 'track'
			? { ...edge, id: EDGE_ID, channelMap: AUTHORED_MAP } : edge) },
	});
}

function idleSends() {
	return createFixtureArray(64, (index) => ({
		id: `aux-${index}`, name: `Aux ${index}`, color: '#667788', gain: 1, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [], channelCount: 2,
	}));
}

async function renderVoice(project: SoundscaperProject, values: readonly number[], includeTrackPan = true, trackId = 'voice'): Promise<number[]> {
	const context = new OfflineAudioContext(project.masterChannels, FRAMES, SAMPLE_RATE);
	const graph = buildProjectGraphV21(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode,
		project as unknown as EngineProject, { metering: false, includeTrackPan });
	const input = graph.trackInputs.get(trackId);
	assert.ok(input);
	const source = context.createBufferSource();
	const buffer = context.createBuffer(values.length, FRAMES, SAMPLE_RATE);
	for (const [channel, value] of values.entries()) buffer.getChannelData(channel).fill(value);
	source.buffer = buffer;
	(source as unknown as AudioBufferSourceNode).connect(input);
	source.start();
	const rendered = await context.startRendering();
	return createFixtureArray(project.masterChannels, (index) => rendered.getChannelData(index)[FRAMES - 1]!);
}
