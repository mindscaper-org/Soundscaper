/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../src/common/editor/engine/runtime-class.ts';
import { ENGINE_EMIT_POSITION, ENGINE_SCHEDULE_CURRENT_PLAYBACK } from '../src/common/editor/engine/runtime-symbols.ts';
import type { EngineRuntimeHost } from '../src/common/editor/engine/runtime-types.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { TrackAutomationRuntime } from '../src/common/editor/track-automation-runtime.ts';
import { useSoundscaperWorkflowWorkspace } from '../src/common/editor/ui/workspace/useSoundscaperWorkflowWorkspace.ts';
import { createSoundscaperAutomationControllerBinding } from '../src/soundscaper/editor-automation-controller.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';
import { MockAudioBuffer, MockAudioContext } from './helpers/mock-audio-context.js';
import { installReactTestDom } from './helpers/react-test-dom.ts';

const SAMPLE_RATE = 48_000;
const ADDRESS = { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' } as const;

for (const [label, seekFrame, action] of [
	['clock advances', null, 'release'],
	['backward seek', 40, 'release'],
	['forward seek', 90, 'release'],
	['backward seek before a mode switch', 40, 'mode'],
] as const) test(`Touch capture uses the current playback run when ${label}`, async context => {
	const fixture = playbackFixture();
	const { binding, engine, runtime, observe } = fixture;
	const openingLane = fixture.project.automationLanes[0];
	const prepare = deferred<void>();
	const schedules: Promise<number>[] = [];
	const schedule = runtime[ENGINE_SCHEDULE_CURRENT_PLAYBACK].bind(runtime);
	context.mock.method(runtime, ENGINE_SCHEDULE_CURRENT_PLAYBACK, (frame: number) => {
		const pending = prepare.promise.then(() => schedule(frame));
		schedules.push(pending);
		return pending;
	});
	try {
		await engine.play();
		binding.actions.setMode('touch', 'voice-gain');
		observe(10);
		const token = binding.actions.beginGesture('voice-gain', 0.5);
		observe(20);
		binding.actions.previewGesture(token, 0.25);
		observe(65);
		if (seekFrame !== null) {
			assert.equal(engine.seek(seekFrame), seekFrame);
			assert.equal(schedules.length, 1);
			assert.equal(engine.getPositionFrames(), 65, 'the previous source clock is still reporting');
			assert.equal(binding.actions.getSnapshot().active, false);
			assert.equal(binding.actions.getSnapshot().gestureActive, true, 'the old pointer can still finish');
			assert.equal(binding.actions.previewGesture(token, 0.95), undefined);
		}
		const released = action === 'release' ? binding.actions.releaseGesture(token, 0.8) : binding.actions.setMode('read');
		assert.equal(fixture.commits, seekFrame === null ? 1 : 0);
		assert.equal(binding.actions.getSnapshot().active, false);
		if (seekFrame === null) {
			assert.equal(fixture.project.automationLanes[0]?.points.find(point => point.position === 65)?.value, 0.8);
		} else {
			if (action === 'release') assert.deepEqual(released, { owner: 'lane', committed: false, result: null });
			assert.equal(fixture.project.automationLanes[0], openingLane);
			prepare.resolve();
			await Promise.all(schedules);
			assert.equal(engine.getPositionFrames(), seekFrame);
			assert.equal(runtime.graph?.trackGainParams.get('voice')?.param.value, 0.5);
			if (action === 'mode') assert.equal(binding.actions.cancelGesture(token), false);
			assert.equal(binding.actions.getSnapshot().gestureActive, false);
			binding.actions.setMode('touch', 'voice-gain');
			assert.equal(binding.actions.cancelGesture(binding.actions.beginGesture('voice-gain')), true);
		}
	} finally {
		prepare.resolve();
		await Promise.allSettled(schedules);
		binding.dispose();
		await engine.dispose();
	}
});

for (const lateMove of [false, true]) test(`Stop finishes Touch once and accepts pointer up ${lateMove ? 'after a late move' : 'immediately'}`, async () => {
	const fixture = playbackFixture();
	const { binding, engine, observe } = fixture;
	const dom = installReactTestDom();
	const reactGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const priorAct = reactGlobal.IS_REACT_ACT_ENVIRONMENT;
	reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.container as unknown as Element);
	const controller = { actions: { audioAutomation: binding.actions } };
	let runtime: TrackAutomationRuntime | undefined;
	function WorkflowProbe(): null {
		runtime = useSoundscaperWorkflowWorkspace({ productId: 'soundscaper', controller, project: fixture.project,
			openSurface: () => undefined })?.automationRuntime;
		return null;
	}
	function automation() {
		assert.ok(runtime);
		return runtime;
	}
	try {
		binding.actions.setMode('touch', 'voice-gain');
		await engine.play();
		await act(async () => { root.render(createElement(WorkflowProbe)); });
		observe(10);
		let pointer: unknown;
		await act(async () => { pointer = automation().beginGesture?.('voice-gain', 0.5); });
		assert.ok(pointer);
		observe(20);
		await act(async () => { await automation().previewGesture?.(pointer, 0.25); });
		observe(30);
		await act(async () => { engine.stop(); root.render(createElement(WorkflowProbe)); });
		assert.equal(fixture.commits, 1);
		const stoppedLane = fixture.project.automationLanes[0];
		assert.equal(stoppedLane?.points.find(point => point.position === 20)?.value, 0.25);
		if (lateMove) await act(async () => { await automation().previewGesture?.(pointer, 0.95); });
		await act(async () => { await automation().releaseGesture?.(pointer, 0.8); });
		assert.equal(fixture.commits, 1);
		assert.equal(fixture.project.automationLanes[0], stoppedLane);
		assert.equal(automation().snapshot.gestureActive, false);
		await engine.play();
		await act(async () => {
			const next = automation().beginGesture?.('voice-gain', 0.5);
			assert.ok(next);
			assert.notEqual(next, pointer);
			await automation().cancelGesture?.(next);
		});
	} finally {
		await act(async () => { root.unmount(); });
		reactGlobal.IS_REACT_ACT_ENVIRONMENT = priorAct;
		dom.restore();
		binding.dispose();
		await engine.dispose();
	}
});

void test('Touch reuses one capture point identity while the playhead holds the same sample', async context => {
	const fixture = playbackFixture();
	const { binding, engine, observe } = fixture;
	try {
		await engine.play();
		binding.actions.setMode('touch', 'voice-gain');
		const randomUUID = globalThis.crypto.randomUUID.bind(globalThis.crypto);
		let generated = 0;
		const probe = context.mock.method(globalThis.crypto, 'randomUUID', () => {
			if (new Error().stack?.includes('appendSample')) generated++;
			return randomUUID();
		});
		try {
			observe(10);
			const token = binding.actions.beginGesture('voice-gain', 0.5);
			observe(20);
			for (let movement = 0; movement < 64; movement++) {
				const preview = binding.actions.previewGesture(token, movement / 84);
				assert.ok(preview && typeof preview === 'object' && 'value' in preview);
				assert.equal(preview.value, movement / 84);
			}
			assert.equal(binding.actions.getSnapshot().capturePointCount, 2);
			observe(30);
			const released = binding.actions.releaseGesture(token, 0.25);
			assert.ok(released && typeof released === 'object' && 'committed' in released);
			assert.equal(released.committed, true);
		} finally { probe.mock.restore(); }
		const points = fixture.project.automationLanes[0]?.points ?? [];
		assert.deepEqual(points.filter(({ position }) => typeof position === 'number' && position >= 10 && position <= 30)
			.map(({ position, value }) => [position, value]), [[10, 0.5], [20, 0.75], [30, 0.25]]);
		assert.equal(new Set(points.map(({ id }) => id)).size, points.length);
		assert.equal(fixture.commits, 1);
		assert.equal(generated, 3, 'each distinct captured sample gets one stable point identity');
	} finally {
		binding.dispose();
		await engine.dispose();
	}
});

void test('passive playback skips automation capture reads and armed Write still follows the real engine clock', async () => {
	const fixture = playbackFixture();
	const { binding, engine, runtime, observe } = fixture;
	try {
		const opening = fixture.project.automationLanes[0];
		assert.ok(opening);
		await engine.play();
		const passiveStart = fixture.authorityReads;
		for (let frame = 10; frame < 74; ++frame) observe(frame);
		const passiveReads = fixture.authorityReads - passiveStart;
		assert.equal(runtime.graph?.trackGainParams.get('voice')?.param.value, 0.5);
		assert.equal(fixture.project.automationLanes[0], opening);
		assert.equal(fixture.commits, 0);
		binding.actions.setMode('read', 'voice-gain');
		const selectedReadStart = fixture.authorityReads;
		observe(74);
		assert.equal(fixture.authorityReads - selectedReadStart, 1);
		engine.stop();
		engine.seek(0);
		binding.actions.setMode('write', 'voice-gain');
		await engine.play();
		assert.equal(binding.actions.getSnapshot().active, true);
		observe(64);
		const gesture = binding.actions.beginGesture('voice-gain', 0.25);
		observe(96);
		binding.actions.previewGesture(gesture, 0.25);
		binding.actions.releaseGesture(gesture, 0.25);
		const armedStart = fixture.authorityReads;
		observe(144);
		assert.equal(fixture.authorityReads - armedStart, 1);
		engine.stop();
		assert.equal(fixture.commits, 1);
		assert.deepEqual(fixture.project.automationLanes[0]?.points.filter(point => point.position === 144).map(point => point.value), [0.25]);
		binding.actions.setMode('read', null);
		engine.seek(0);
		await engine.play();
		const resumedStart = fixture.authorityReads;
		observe(15);
		assert.equal(fixture.commits, 1);
		assert.equal(passiveReads, 0, 'idle playback should skip automation-session authority reads');
		assert.equal(fixture.authorityReads - resumedStart, 0);
	} finally {
		binding.dispose();
		await engine.dispose();
	}
});

for (const mode of ['touch', 'trim', 'latch'] as const) {
	void test(`armed ${mode} skips clock reads until a gesture starts`, async () => {
		const fixture = playbackFixture();
		const { binding, engine, runtime, observe } = fixture;
		try {
			const opening = fixture.project.automationLanes[0];
			await engine.play();
			binding.actions.setMode(mode, 'voice-gain');
			const before = fixture.authorityReads;
			for (let frame = 10; frame < 74; ++frame) observe(frame);
			const armedReads = fixture.authorityReads - before;
			assert.equal(binding.actions.getSnapshot().active, false);
			assert.equal(runtime.graph?.trackGainParams.get('voice')?.param.value, 0.5);
			assert.equal(fixture.project.automationLanes[0], opening);
			assert.equal(fixture.commits, 0);

			const gesture = binding.actions.beginGesture('voice-gain', 0.5);
			observe(96);
			binding.actions.previewGesture(gesture, 0.25);
			observe(112);
			binding.actions.releaseGesture(gesture, 0.25);
			assert.equal(fixture.commits, mode === 'latch' ? 0 : 1);
			if (mode === 'latch') observe(144);
			engine.stop();
			assert.equal(fixture.commits, 1);
			const captured = fixture.project.automationLanes[0];
			assert.ok(captured);
			assert.equal(captured.points.find(point => point.position === 73)?.value, 0.5);
			assert.equal(captured.points.find(point => point.position === (mode === 'latch' ? 144 : 112))?.value, 0.25);

			binding.actions.setMode(mode, 'voice-gain');
			fixture.lockDocument();
			assert.equal(binding.actions.getSnapshot().mode, 'read');
			assert.equal(binding.actions.getSnapshot().laneId, null);
			assert.equal(fixture.project.automationLanes[0], captured);
			assert.equal(armedReads, 0, 'clock ticks while waiting for a gesture should skip authority reads');
		} finally {
			binding.dispose();
			await engine.dispose();
		}
	});
}

function playbackFixture() {
	let project = createSoundscaperProject({ id: 'touch-playhead', sampleRate: SAMPLE_RATE,
		sources: [createAudioSource({ id: 'voice-pcm', sampleRate: SAMPLE_RATE, frameCount: SAMPLE_RATE, channelCount: 1 })],
		clips: [createAudioClip({ id: 'voice-clip', sourceId: 'voice-pcm', durationFrames: SAMPLE_RATE })],
		tracks: [createAudioTrack({ id: 'voice', clipIds: ['voice-clip'] })],
		automationLanes: [{ id: 'voice-gain', address: ADDRESS, timebase: 'absolute-samples',
			points: [{ id: 'start', position: 0, value: 0.5 }, { id: 'end', position: SAMPLE_RATE, value: 0.5 }],
			segments: [{ kind: 'hold' }] }],
	});
	const clock = new MockAudioContext();
	const engine = createAudioEditorEngine({ audioContextFactory: () => clock as unknown as EngineAudioContext });
	const runtime = engine as unknown as EngineRuntimeHost;
	let commits = 0;
	let authorityReads = 0;
	let lockReadOnly = false;
	const documentListeners = new Set<() => void>();
	const binding = createSoundscaperAutomationControllerBinding({
		get project() { return project; },
		engine,
		actions: { edit: { commit(command) {
			commits++;
			project = applySoundscaperProjectCommand(project, command as AudioEditorCommand);
			return project;
		} } },
		getSnapshot: () => { authorityReads++; return { lockReadOnly }; },
		subscribe(listener) {
			documentListeners.add(listener);
			return () => documentListeners.delete(listener);
		},
	});
	engine.loadProject(project as unknown as EngineProject,
		new Map([['voice-pcm', new MockAudioBuffer(1, SAMPLE_RATE, SAMPLE_RATE) as unknown as AudioBuffer]]));
	return { binding, engine, runtime, get project() { return project; }, get commits() { return commits; }, get authorityReads() { return authorityReads; }, lockDocument() {
		lockReadOnly = true;
		for (const listener of documentListeners) listener();
	}, observe(frame: number) {
		clock.currentTime = runtime.playbackStartTime + (frame + 0.25) / SAMPLE_RATE;
		assert.equal(engine.getPositionFrames(), frame);
		runtime[ENGINE_EMIT_POSITION]();
	} };
}
