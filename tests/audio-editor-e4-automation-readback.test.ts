/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMixerParameterActions } from '../src/common/editor/controller/composition/internal/mixer-parameter-actions.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { stripParameterDescriptor } from '../src/common/editor/effect-parameter-descriptors.ts';
import { ScheduledParameterRegistry, type ScheduledParameterMessage } from '../src/common/editor/engine/scheduled-parameter-registry.ts';
import { scheduleAutomationLaneV21 } from '../src/common/editor/engine/automation-lane-scheduler-v21.ts';
import { engineAutomationControlMethods } from '../src/common/editor/engine/automation-control-v21.ts';
import { ENGINE_ASSERT_ACTIVE } from '../src/common/editor/engine/runtime-symbols.ts';
import type { EngineRuntimeHost } from '../src/common/editor/engine/runtime-types.ts';
import { createSoundscaperAutomationControllerBinding } from '../src/soundscaper/editor-automation-controller.ts';

for (const mode of ['touch', 'latch', 'write', 'trim'] as const) test(`cancelled ${mode} restores the future lane schedule without changing history`, () => {
	const f = fixture();
	const binding = f.createGestureBinding();
	try {
		binding.actions.setMode(mode, 'gain');
		const token = binding.actions.beginGesture('gain', .7);
		binding.actions.previewGesture(token, .9);
		f.context.currentTime = 1.5;
		binding.actions.cancelGesture(token);
		assert.equal(f.commits(), 0);
		assert.ok(f.events.some(event => event.value === .8 && event.time === 4));
		assert.equal(f.events.at(-1)?.time, 10);
		assert.equal(binding.actions.getSnapshot().active, false);
	} finally { binding.dispose(); }
});

test('the active mixer cancels a preview and restores the future lane without changing history', () => {
	const f = fixture();
	f.mixer.beginParameterGesture(f.lane.address);
	f.mixer.previewParameterGesture(f.lane.address, 0.9);
	f.context.currentTime = 1.5;
	assert.notEqual(f.mixer.cancelParameterGesture(f.lane.address), false);
	assert.equal(f.commits(), 0);
	assert.ok(f.events.some(event => event.value === 0.8 && event.time === 4), 'restore the independently authored future gain step');
	assert.equal(f.events.at(-1)?.time, 10);
});

test('a no-gesture lane keeps its original future schedule', () => {
	const f = fixture();
	assert.equal(f.mixer.cancelParameterGesture(f.lane.address), false);
	assert.ok(f.events.some(event => event.value === .8 && event.time === 4));
	assert.equal(f.commits(), 0);
});

test('readback restores every already-queued loop body, including a partial first iteration', () => {
	for (const startFrame of [0, 96_000]) {
		const f = fixture({ loop: true, startFrame });
		f.preview(0.9);
		f.context.currentTime = 1.5; f.restore();
		const firstStep = (192_000 - startFrame) / 48_000;
		for (const time of [firstStep, firstStep + 5, firstStep + 10]) {
			assert.ok(f.events.some(event => event.value === .8 && event.time === time), `retained step at ${time}`);
		}
		assert.equal(f.events.at(-1)?.time, 15 - startFrame / 48_000);
		assert.equal(f.commits(), 0);
	}
});

test('the current loop cursor resumes on the original input clock after multiple iterations', () => {
	const f = fixture({ loop: true }); f.context.currentTime = 7;
	f.preview(0.9);
	f.context.currentTime = 7.5; f.restore();
	for (const time of [9, 14]) assert.ok(f.events.some(event => event.value === .8 && event.time === time));
	assert.equal(f.events.at(-1)?.time, 15);
});

for (const sampleRate of [44_100, 48_000, 96_000]) test(`readback keeps project ${sampleRate} and native 48k clocks, speed and path latency`, () => {
	const f = fixture({ sampleRate, playbackRate: 1.25, graphLatency: 256, targetLatency: 64 });
	f.context.currentTime = .25;
	f.preview(0.9);
	f.context.currentTime = .5; f.restore();
	const expectedTime = 192_000 / (sampleRate * 1.25) + 64 / 48_000;
	assert.ok(f.events.some(event => event.value === .8 && Math.abs(event.time - expectedTime) < 1e-12));
});

test('readback scheduling failure preflights the queued-window work bound before replacing any events', () => {
	const f = fixture({ loop: true });
	f.preview(0.9);
	const before = structuredClone(f.events);
	f.engine.loopScheduleTime = 1e9;
	assert.throws(() => f.restore(), /bounded/iu);
	assert.deepEqual(f.events, before);
	assert.equal(f.commits(), 0);
});

test('musical gain readback retains the authoritative beat clock and future step', () => {
	const f = fixture({ musical: true });
	f.context.currentTime = 1.5; f.restore();
	assert.ok(f.events.some(event => event.value === .8 && event.time === 4));
});

test('message targets receive a complete future continuation with their existing revision protocol', () => {
	const f = fixture({ message: true });
	f.preview(0.9);
	const before = f.packets.at(-1)!;
	f.context.currentTime = 1.5; f.restore();
	const restored = f.packets.at(-1)!;
	assert.ok(restored.revision > before.revision);
	assert.equal(restored.contextStartTime, 1.5);
	assert.ok(restored.events.some(event => event.value === .8 && event.frameOffset === 120_000));
	assert.equal(f.commits(), 0);
});

test('a retired graph target cannot publish queued loop continuation to its replacement', () => {
	const f = fixture({ loop: true });
	const incoming: number[] = [];
	f.onWrite(() => {
		f.registry.clear();
		f.registry.registerMessageTarget(stripParameterDescriptor(f.lane.address), packet => { incoming.push(packet.revision); });
	});
	assert.throws(() => f.restore(), /active graph/iu);
	assert.deepEqual(incoming, []);
	assert.equal(f.commits(), 0);
});

test('retiring the graph before readback makes restoration inert', () => {
	const f = fixture();
	const before = structuredClone(f.events);
	Reflect.set(f.engine, 'graph', null);
	assert.equal(f.restore(), false);
	assert.deepEqual(f.events, before);
	assert.equal(f.commits(), 0);
});

interface Event { value: number; time: number }
function fixture(options: Readonly<{ loop?: boolean; startFrame?: number; sampleRate?: number;
	playbackRate?: number; graphLatency?: number; targetLatency?: number; musical?: boolean; message?: boolean }> = {}) {
	const sampleRate = options.sampleRate ?? 48_000, playbackRate = options.playbackRate ?? 1;
	const startFrame = options.startFrame ?? 0, targetLatency = options.targetLatency ?? 0;
	const graphLatency = options.graphLatency ?? 0, windowEnd = options.loop ? 240_000 : 480_000;
	const project = createSoundscaperProject({ id: 'readback', sampleRate, tracks: [createAudioTrack({ id: 'voice' })],
		automationLanes: [{ id: 'gain', address: { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' },
			timebase: options.musical ? 'musical-beats' : 'absolute-samples',
			points: [{ id: 'a', position: options.musical ? { num: 0, den: 1 } : 0, value: .2 },
				{ id: 'b', position: options.musical ? { num: 8, den: 1 } : 192_000, value: .8 },
				{ id: 'c', position: options.musical ? { num: 20, den: 1 } : 480_000, value: .8 }],
			segments: [{ kind: 'hold' }, { kind: 'hold' }] }] });
	const lane = project.automationLanes[0]!;
	const registry = new ScheduledParameterRegistry();
	const events: Event[] = [], packets: ScheduledParameterMessage[] = [];
	let onWrite: (() => void) | null = null;
	const param = {
		setValueAtTime(value: number, time: number) { events.push({ value, time }); const callback = onWrite; onWrite = null; callback?.(); },
		linearRampToValueAtTime(value: number, time: number) { events.push({ value, time }); },
		cancelScheduledValues(time: number) {
			// Native AudioParam cancellation removes events at/after the given time.
			for (let index = events.length - 1; index >= 0; index--) if (events[index]!.time >= time) events.splice(index, 1);
		},
	} as unknown as AudioParam;
	if (options.message) registry.registerMessageTarget(stripParameterDescriptor(lane.address), packet => { packets.push(packet); }, { latencyFrames: targetLatency });
	else registry.registerAudioParam(stripParameterDescriptor(lane.address), param, { latencyFrames: targetLatency });
	const schedule = (fromFrame: number, time: number) => scheduleAutomationLaneV21(lane, registry, {
		fromFrame, toFrame: windowEnd, contextStartTime: time, sampleRate, contextSampleRate: 48_000, transportRate: playbackRate, tempoMap: project.tempoMap });
	schedule(startFrame, 0);
	const firstLoop = (windowEnd - startFrame) / (sampleRate * playbackRate), period = windowEnd / (sampleRate * playbackRate);
	if (options.loop) { schedule(0, firstLoop); schedule(0, firstLoop + period); }
	const context = { currentTime: 1, sampleRate: 48_000 };
	const engine = { context, project, graph: { parameterRegistry: registry, latencyFrames: graphLatency },
		sampleRate, playbackRate, state: 'playing', playbackStartFrame: startFrame, playbackStartTime: graphLatency / 48_000,
		playEndFrame: windowEnd, loop: { enabled: Boolean(options.loop), startFrame: 0, endFrame: windowEnd },
		loopScheduleTime: options.loop ? firstLoop + 2 * period : 0,
		getPositionFrames: () => {
			const elapsed = Math.max(0, Math.floor((context.currentTime - graphLatency / 48_000) * sampleRate * playbackRate));
			return options.loop ? elapsed < windowEnd - startFrame ? startFrame + elapsed
				: (elapsed - (windowEnd - startFrame)) % windowEnd : Math.min(windowEnd, startFrame + elapsed);
		},
		[ENGINE_ASSERT_ACTIVE]() {},
		get positionFrame() { return engine.getPositionFrames(); },
	};
	let commits = 0;
	const runtime = engine as unknown as EngineRuntimeHost;
	const preview = (value: number) => engineAutomationControlMethods.previewScheduledParameter.call(runtime, lane.address, value);
	const restore = () => engineAutomationControlMethods.restoreScheduledAutomationLane.call(runtime, lane);
	const commit = () => { commits++; throw new Error('Cancel must never publish a command.'); };
	const createGestureBinding = () => createSoundscaperAutomationControllerBinding({ project,
		engine: { getState: () => ({ state: 'playing' }), getPositionFrames: engine.getPositionFrames,
			subscribePosition: () => () => {}, subscribeState: () => () => {},
			previewScheduledParameter: (_, value) => preview(value), restoreScheduledAutomationLane: restore },
		actions: { edit: { commit } }, getSnapshot: () => ({ transportState: 'playing' }), subscribe: () => () => {},
	});
	const mixer = createMixerParameterActions({
		getProject: () => project,
		state: { readOnly: false },
		copy: { projectNotFound: 'No project', projectReadOnly: 'Read only' },
		engine: {
			previewScheduledParameter: (_, value) => preview(value),
			restoreScheduledAutomationLane: restore,
		},
		commit,
	});
	return { mixer, preview, restore, engine, context, events, packets, registry, lane, createGestureBinding,
		onWrite(callback: () => void) { onWrite = callback; }, commits: () => commits };
}
