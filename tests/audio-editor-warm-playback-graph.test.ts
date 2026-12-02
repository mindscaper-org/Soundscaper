/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { enablePlaybackWorkletPreload } from '../src/common/editor/engine/playback-worklet-preload.ts';
import type { EngineRuntimeOptions } from '../src/common/editor/engine/lifecycle.ts';
import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../src/common/editor/engine/runtime-class.ts';
import type { EngineRuntimeHost } from '../src/common/editor/engine/runtime-types.ts';
import type { EngineProject, EngineTrack } from '../src/common/editor/engine/types.ts';
import { createRackProject, MockAudioWorkletNode } from './helpers/audio-editor-runtime-harness.js';
import { MockAudioBuffer, MockAudioContext, MockChunkStreamClient } from './helpers/mock-audio-context.js';
import { waitFor } from './helpers/async-test-control.ts';

function fixture(t: TestContext, options: EngineRuntimeOptions = {}) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
	Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: MockAudioWorkletNode });
	t.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'AudioWorkletNode', descriptor);
		else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
	});
	const context = new MockAudioContext();
	const engine = createAudioEditorEngine({ ...options, audioContextFactory: () => context as unknown as EngineAudioContext,
		monotonicNow: () => context.currentTime * 1000 });
	enablePlaybackWorkletPreload(engine);
	t.after(async () => { await engine.dispose(); });
	const project: EngineProject & { readonly tracks: readonly EngineTrack[] } =
		createRackProject({ tracks: [{ id: 'track', effects: [] }] });
	const buffers = new Map([['source-1', new MockAudioBuffer(2, 4_800, 48_000) as unknown as AudioBuffer]]);
	return { context, engine, runtime: engine as unknown as EngineRuntimeHost, project, buffers };
}

test('opening prepares the mixer and Stop retires only each playback schedule', async t => {
	const { context, engine, runtime, project, buffers } = fixture(t);
	const currentGraph = () => runtime.graph;
	engine.loadProject(project, buffers);
	await waitFor(() => context.nodeKinds.includes('stereo-panner'), 'the stopped project mixer');
	assert.equal(context.bufferSources.length, 0);
	assert.equal(currentGraph(), null);
	await engine.play();
	const first = currentGraph();
	assert.ok(first);
	const input = first.trackInputs.get('track');
	assert.ok(input);
	const voice = context.bufferSources[0];
	assert.ok(voice);
	engine.stop();
	assert.equal(first.abortController.signal.aborted, true);
	assert.equal(voice.stopped, true);
	assert.equal(voice.disconnected, true);
	assert.equal(currentGraph(), null);
	await engine.play();
	assert.notEqual(currentGraph(), first);
	assert.equal(currentGraph()?.trackInputs.get('track'), input);
	assert.equal(context.bufferSources.length, 2);
	assert.notEqual(context.bufferSources[1], voice);
	assert.equal(context.nodeKinds.filter(kind => kind === 'stereo-panner').length, 1);
});

test('scrub grains, a playing seek and replay share the prebuilt effect rack', async t => {
	const { context, engine, runtime, buffers } = fixture(t);
	const project = createRackProject({ tracks: [{ id: 'track', effects: [
		{ id: 'tremolo', type: 'tremolo', params: { depth: 40 } },
	] }] });
	const currentGraph = () => runtime.graph;
	engine.loadProject(project, buffers);
	await waitFor(() => context.workletNodes.length === 1, 'the prebuilt rack');
	await engine.scrub(200, { durationMs: 16 });
	const first = currentGraph();
	assert.ok(first);
	assert.equal(context.workletNodes.length, 1);
	const input = first.trackInputs.get('track');
	const source = context.bufferSources[0];
	context.currentTime = 0.02;
	await engine.scrub(600, { durationMs: 16 });
	assert.ok(first.abortController.signal.aborted);
	assert.equal(source.disconnected, true);
	assert.equal(currentGraph()?.trackInputs.get('track'), input);
	await waitFor(() => currentGraph() === null, 'the scrub grain to expire');
	engine.endScrub();
	await engine.play();
	assert.equal(currentGraph()?.trackInputs.get('track'), input);
	engine.seek(800);
	await waitFor(() => context.bufferSources.length === 4, 'the seek to start a new source');
	assert.equal(currentGraph()?.trackInputs.get('track'), input);
	assert.equal(context.workletNodes.length, 1);
});

test('a gained clip reuses its gain chain while stopped sources retire independently', async t => {
	const { context, engine, project, buffers } = fixture(t);
	engine.loadProject({ ...project, clips: project.clips?.map(clip => ({ ...clip, gain: 0.5 })) }, buffers);
	await engine.play();
	const first = context.bufferSources[0]!;
	const input = first.connections[0];
	assert.ok(input);
	engine.stop();
	await engine.play();
	const second = context.bufferSources[1]!;
	assert.ok(second.connections[0] === input, "the second source connects to the retained gain chain");
	first.onended?.();
	assert.ok(second.connections[0] === input, "the second source connects to the retained gain chain");
	assert.equal(input.connections.length, 1, 'a retired source cannot disconnect a reused chain');
});

test('successive streamed scrub windows reconfigure a retained worklet', async t => {
	const streamClient = Object.assign(new MockChunkStreamClient(), { reusableOutputNodes: true });
	const { context, engine, project } = fixture(t, { chunkStreamClient: streamClient });
	engine.loadProject(project, new Map(), { chunkSources: new Map([['source-1', {
		channelCount: 2, frameCount: 4_800, chunkFrames: 4_800, sampleRate: 48_000,
		readStorageChunk: () => [new Float32Array(4_800), new Float32Array(4_800)],
	}]]) });
	await engine.scrub(200, { durationMs: 16 });
	context.currentTime = 0.02;
	await engine.scrub(600, { durationMs: 16 });
	assert.equal(streamClient.opens.length, 2);
	assert.equal(streamClient.handles[0]?.cancelled, true);
	assert.equal(streamClient.opens[0]?.outputPort, streamClient.opens[1]?.outputPort);
	assert.deepEqual(streamClient.opens.map((open: { startFrame: number }) => open.startFrame), [200, 600]);
	assert.equal(context.workletNodes.filter(node => node.name === 'kw-audio-chunk-stream').length, 1);
});

test('a playing edit replaces the old graph once, then Stop and Play reuse its mixer', async t => {
	const { context, engine, runtime, project, buffers } = fixture(t);
	const currentGraph = () => runtime.graph;
	const original = { ...project, id: 'editable-mixer' };
	engine.loadProject(original, buffers);
	await engine.play();
	const previous = currentGraph()?.trackInputs.get('track');
	const edited = { ...original, tracks: original.tracks.map(track => ({ ...track, pan: 0.5 })) };
	await engine.applyProject(edited, buffers);
	const replacement = currentGraph()?.trackInputs.get('track');
	assert.ok(replacement);
	assert.notEqual(replacement, previous);
	engine.stop();
	await engine.play();
	assert.equal(currentGraph()?.trackInputs.get('track'), replacement);
	assert.equal(context.nodeKinds.filter(kind => kind === 'stereo-panner').length, 2);
});

test('a stopped edit prepares an updated mixer before the next scrub or Play', async t => {
	const { context, engine, runtime, project, buffers } = fixture(t);
	const currentGraph = () => runtime.graph;
	engine.loadProject(project, buffers);
	await waitFor(() => context.nodeKinds.includes('stereo-panner'), 'the original stopped mixer');
	await engine.play();
	const previous = currentGraph()?.trackInputs.get('track');
	engine.stop();
	const edited = { ...project, tracks: project.tracks.map(track => ({ ...track, pan: -0.5 })) };
	await engine.applyProject(edited, buffers);
	await waitFor(() => context.nodeKinds.filter(kind => kind === 'stereo-panner').length === 2, 'the edited stopped mixer');
	await engine.scrub(200);
	assert.notEqual(currentGraph()?.trackInputs.get('track'), previous);
	engine.endScrub();
	await engine.play();
	assert.equal(context.nodeKinds.filter(kind => kind === 'stereo-panner').length, 2);
});

test('a live worklet parameter change prepares a replacement after stopping', async t => {
	const { context, engine, buffers } = fixture(t);
	const project = createRackProject({ tracks: [{ id: 'track', effects: [
		{ id: 'tremolo', type: 'tremolo', params: { depth: 40 } },
	] }] });
	engine.loadProject(project, buffers);
	await engine.play();
	assert.equal(context.workletNodes.length, 1);
	assert.equal(typeof engine.configureRackEffect('track', 'track', 'tremolo', { depth: 60 }), 'number');
	engine.stop();
	await waitFor(() => context.workletNodes.length === 2, 'the stopped rack with the live edit');
	await engine.play();
	assert.equal(context.workletNodes.length, 2);
});

test('retiring a run cancels future track gain automation on the retained mixer', async t => {
	const { context, engine, runtime, project, buffers } = fixture(t);
	const withEnvelope = { ...project, tracks: project.tracks.map(track => ({ ...track,
		envelope: [{ frame: 0, value: 0.25 }, { frame: 2_400, value: 0.75 }],
	})) };
	const currentGraph = () => runtime.graph;
	engine.loadProject(withEnvelope, buffers);
	await engine.play();
	const gain = currentGraph()?.trackGainParams.get('track')?.param;
	assert.ok(gain);
	let canceledAt: number | undefined;
	gain.cancelScheduledValues = time => { canceledAt = time; return gain; };
	context.currentTime = 0.02;
	engine.stop();
	assert.equal(canceledAt, 0.02);
	await engine.scrub(2_400);
	assert.equal(currentGraph()?.trackGainParams.get('track')?.param === gain, true);
});

test('bitcrusher and band dynamics retain their worklets and reset on each source clock', async t => {
	const { context, engine, buffers } = fixture(t);
	const project = createRackProject({ tracks: [{ id: 'track', effects: [
		{ id: 'crush', type: 'bitcrusher', params: { bitDepth: 8 } },
		{ id: 'deess', type: 'deesser', params: {} },
	] }] });
	engine.loadProject(project, buffers);
	await waitFor(() => context.workletNodes.length === 2, 'the stopped dynamics and bitcrusher rack');
	await engine.play();
	engine.stop();
	context.currentTime = 0.02;
	await engine.scrub(200);
	assert.equal(context.workletNodes.length, 2);
	for (const node of context.workletNodes as readonly { parameters: ReadonlyMap<string, { events: readonly unknown[][] }> }[]) {
		assert.deepEqual(node.parameters.get('playbackRun')?.events.at(-1), ['set', 3, context.bufferSources[1]?.started?.[0]]);
	}
});

test('filter and tremolo nodes survive replay and receive new source-clock run identifiers', async t => {
	const { context, engine, runtime, buffers } = fixture(t);
	const project = createRackProject({ tracks: [{ id: 'track', effects: [
		{ id: 'filter', type: 'highpass-filter', params: { frequency: 80 } },
		{ id: 'tremolo', type: 'tremolo', params: { depth: 40 } },
	] }] });
	engine.loadProject(project, buffers);
	await waitFor(() => context.workletNodes.length === 2, 'the parked effect rack');
	const processors = context.workletNodes.slice() as readonly {
		parameters: ReadonlyMap<string, { events: readonly unknown[][] }>;
		disconnected: boolean;
	}[];
	assert.equal(runtime.graph, null);
	await engine.play();
	const firstTime: number = context.bufferSources[0]?.started?.[0] as number;
	for (const node of processors) assert.deepEqual(node.parameters.get('playbackRun')?.events.at(-1), ['set', 2, firstTime]);
	context.currentTime = 0.02;
	engine.stop();
	for (const node of processors) {
		assert.deepEqual(node.parameters.get('playbackRun')?.events.at(-1), ['set', 0, context.currentTime]);
		assert.equal(node.disconnected, false);
	}
	await engine.play();
	const secondTime: number = context.bufferSources[1]?.started?.[0] as number;
	for (const node of processors) assert.deepEqual(node.parameters.get('playbackRun')?.events.at(-1), ['set', 3, secondTime]);
	assert.equal(context.workletNodes.length, 2);
	engine.stop();
	await engine.applyProject({ ...project, tracks: [] }, buffers);
	for (const node of processors) assert.equal(node.disconnected, true, 'project replacement retires the parked rack');
});
