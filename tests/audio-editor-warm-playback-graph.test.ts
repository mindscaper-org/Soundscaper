/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { enablePlaybackWorkletPreload } from '../src/common/editor/engine/playback-worklet-preload.ts';
import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../src/common/editor/engine/runtime-class.ts';
import type { EngineRuntimeHost } from '../src/common/editor/engine/runtime-types.ts';
import { createRackProject, MockAudioWorkletNode } from './helpers/audio-editor-runtime-harness.js';
import { MockAudioBuffer, MockAudioContext } from './helpers/mock-audio-context.js';
import { waitFor } from './helpers/async-test-control.ts';

function fixture(t: TestContext) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
	Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: MockAudioWorkletNode });
	t.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'AudioWorkletNode', descriptor);
		else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
	});
	const context = new MockAudioContext();
	const engine = createAudioEditorEngine({ audioContextFactory: () => context as unknown as EngineAudioContext });
	enablePlaybackWorkletPreload(engine);
	t.after(async () => { await engine.dispose(); });
	const project = createRackProject({ tracks: [{ id: 'track', effects: [] }] });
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
