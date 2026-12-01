/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { enablePlaybackWorkletPreload } from '../src/common/editor/engine/playback-worklet-preload.ts';
import { createAudioEditorEngine } from '../src/common/editor/engine/runtime-class.ts';
import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import type { EngineEffect } from '../src/common/editor/engine/types.ts';
import { deferred, settle, waitFor } from './helpers/async-test-control.ts';
import { createRackProject, MockAudioWorkletNode } from './helpers/audio-editor-runtime-harness.js';
import { MockAudioBuffer, MockAudioContext } from './helpers/mock-audio-context.js';

const tremolo = { id: 'pulse', type: 'tremolo', params: { depth: 40 } };
const bitcrusher = { id: 'crush', type: 'bitcrusher', params: {} };
const isTremoloWorklet = (url: string): boolean => url.endsWith('/standard/worklet.js');
const isLoudnessWorklet = (url: string): boolean => url.endsWith('/ebu-r128-worklet.js');

function fixture(t: TestContext) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
	Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: MockAudioWorkletNode });
	t.after(() => {
		if (descriptor) Object.defineProperty(globalThis, 'AudioWorkletNode', descriptor);
		else Reflect.deleteProperty(globalThis, 'AudioWorkletNode');
	});
	const context = new MockAudioContext();
	context.state = 'suspended';
	const engine = createAudioEditorEngine({
		audioContextFactory: () => context as unknown as EngineAudioContext,
		onMeter: () => undefined,
	});
	enablePlaybackWorkletPreload(engine);
	t.after(async () => { await engine.dispose(); });
	const buffers = new Map([['source-1', new MockAudioBuffer(2, 4_800, 48_000) as unknown as AudioBuffer]]);
	const project = (effects: readonly EngineEffect[] = []) => createRackProject({ tracks: [{ effects: [...effects] }] });
	return { context, engine, buffers, project, urls: context.audioWorkletModules as string[] };
}

test('project activation warms its enabled effects and loudness without resuming or starting audio', async t => {
	const { context, engine, project, buffers, urls } = fixture(t);
	engine.loadProject(project([tremolo, { ...bitcrusher, enabled: false }]), buffers);
	await waitFor(() => urls.some(isTremoloWorklet) && urls.some(isLoudnessWorklet), 'effects and loudness module requests');
	assert.equal(context.state, 'suspended');
	assert.equal(context.bufferSources.length, 0);
	assert.deepEqual(context.nodeKinds.filter(kind => kind.startsWith('audio-worklet:')), ['audio-worklet:kw-standard-effect']);
	assert.equal(urls.length, 2);
	await engine.play();
	engine.stop();
	await engine.play();
	assert.equal(urls.length, 2, 'the context reuses both modules across starts');
	assert.equal(context.bufferSources.length, 2);

	engine.stop();
	await engine.applyProject(project([tremolo, bitcrusher]), buffers);
	await waitFor(() => urls.some(url => url.endsWith('/bitcrusher-worklet.js')), 'the effect enabled by a stopped edit');
	assert.equal(urls.length, 3);
	assert.equal(context.bufferSources.length, 2);
});

test('a failed background load is retried by Play', async t => {
	const { context, engine, project, buffers, urls } = fixture(t);
	let attempts = 0;
	const load = context.audioWorklet.addModule;
	context.audioWorklet.addModule = async (url: string | URL): Promise<void> => {
		if (isTremoloWorklet(String(url)) && attempts++ === 0) throw new Error('Temporary worklet load failure');
		await load(url);
	};
	engine.loadProject(project([tremolo]), buffers);
	await waitFor(() => attempts === 1 && urls.some(isLoudnessWorklet), 'the background attempts');
	await settle();
	assert.equal(engine.getState().state, 'stopped');
	await engine.play();
	assert.equal(attempts, 2);
	assert.equal(engine.getState().state, 'playing');
});

test('pitched Delay fetches its native runtime when Play requests it', async t => {
	const { context, engine, project, buffers, urls } = fixture(t);
	let requests = 0;
	t.mock.method(globalThis, 'fetch', () => {
		requests++;
		return Promise.resolve(new Response(null, { status: 503 }));
	});
	engine.loadProject(project([{ id: 'delay', type: 'multi-tap-delay', params: { pitchShift: 2, mix: 1 } }]), buffers);
	await waitFor(() => urls.some(isTremoloWorklet), 'the standard effect worklet module');
	await settle();
	assert.equal(requests, 0, 'worklet registration does not fetch pitch processing');
	assert.equal(context.workletNodes.length, 0, 'the warm mixer waits for the required runtime');
	await assert.rejects(engine.play(), /Unable to load StaffPad WASM \(503/u);
	assert.equal(requests, 1);
	assert.equal(context.bufferSources.length, 0);
});

test('AI denoise preload registers its module without opening an inference session', async t => {
	const { context, engine, project, buffers, urls } = fixture(t);
	engine.loadProject(project([{ id: 'denoise', type: 'ai-denoise', params: {} }]), buffers);
	await waitFor(() => urls.some(url => url.endsWith('/ai-denoise/worklet.ts')), 'the AI denoise module');
	assert.equal(context.workletNodes.length, 0);
	assert.equal(context.state, 'suspended');
});

test('blank projects and projections replaced before preload need no effect module', async t => {
	const { engine, project, buffers, urls } = fixture(t);
	engine.loadProject({ id: 'empty', tracks: [], clips: [] });
	await settle();
	assert.deepEqual(urls, []);
	engine.loadProject(project([tremolo]), buffers);
	engine.loadProject(project(), buffers);
	await waitFor(() => urls.some(isLoudnessWorklet), 'the current project’s loudness module');
	await settle();
	assert.ok(!urls.some(isTremoloWorklet));
});

test('Play during preload waits for a new context to select its preferred output device', async t => {
	const { context, engine, project, buffers } = fixture(t);
	const selected = deferred<void>();
	const selection = deferred<void>();
	t.after(() => { selected.resolve(); });
	Object.assign(context, { setSinkId: async () => { selection.resolve(); await selected.promise; } });
	await engine.setOutputDevice('preferred-speakers');
	engine.loadProject(project([tremolo]), buffers);
	await selection.promise;
	const playback = engine.play();
	await settle();
	try {
		assert.equal(context.state, 'suspended');
		assert.equal(context.bufferSources.length, 0);
	} finally {
		selected.resolve();
		await playback;
	}
	assert.equal(engine.getOutputDeviceState().activeDeviceId, 'preferred-speakers');
	assert.equal(engine.getState().state, 'playing');
});
