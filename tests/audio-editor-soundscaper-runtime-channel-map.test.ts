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

const SAMPLE_RATE = 48_000;
const FRAMES = 256;
const EDGE_ID = 'authored-voice-order';
const AUTHORED_MAP = [1, 0, 3, 2, 5, 4];

void test('track and master projection reads mixer widths only once through terminal resolution', async () => {
	const wide = wideProject();
	const sends = Array.from({ length: 64 }, (_, index) => ({
		id: `aux-${index}`, name: `Aux ${index}`, color: '#667788', gain: 1, pan: 0, mute: false, solo: false,
		collapsed: false, effectsActive: true, effects: [], channelCount: 2,
	}));
	const project = createSoundscaperProject({ ...wide, mixer: { ...wide.mixer, sends } });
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
	assert.deepEqual([sendWidths, outputWidths], [64, 0]);
	assert.deepEqual(await renderVoice(project, [0.125, 0.25, 0.375, 0.5, 0.625, 0.75]),
		[0.25, 0.125, 0.5, 0.375, 0.75, 0.625]);
	const withSend = { ...observed, mixer: { ...observed.mixer, edges: [...observed.mixer.edges, {
		id: 'aux-return', kind: 'send' as const, source: { kind: 'mixer-node' as const, id: 'aux-0' },
		destination: { kind: 'master' as const }, position: 'post-fader' as const, level: 1,
		enabled: true, channelMap: AUTHORED_MAP,
	}] } };
	sendWidths = 0;
	assert.deepEqual(projectSoundscaperMixerChannelMaps(withSend).mixer.edges.at(-1)?.channelMap, [1, 0, -1, -1, -1, -1]);
	assert.equal(sendWidths, 128);
	assert.equal(outputWidths, 0);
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
		assert.deepEqual(Array.from({ length: 6 }, (_, index) => audio.getChannelData(index)[FRAMES - 1]), [0, 0.5, 0, 0, 0, 0]);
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

async function renderVoice(project: SoundscaperProject, values: readonly number[], includeTrackPan = true): Promise<number[]> {
	const context = new OfflineAudioContext(project.masterChannels, FRAMES, SAMPLE_RATE);
	const graph = buildProjectGraphV21(context as unknown as BaseAudioContext, context.destination as unknown as AudioNode,
		project as unknown as EngineProject, { metering: false, includeTrackPan });
	const input = graph.trackInputs.get('voice');
	assert.ok(input);
	const source = context.createBufferSource();
	const buffer = context.createBuffer(values.length, FRAMES, SAMPLE_RATE);
	for (const [channel, value] of values.entries()) buffer.getChannelData(channel).fill(value);
	source.buffer = buffer;
	(source as unknown as AudioBufferSourceNode).connect(input);
	source.start();
	const rendered = await context.startRendering();
	return Array.from({ length: project.masterChannels }, (_, index) => rendered.getChannelData(index)[FRAMES - 1]!);
}
