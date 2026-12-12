/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import type { EngineAudioContext } from '../src/common/editor/engine/public-api.ts';
import { createAudioEditorEngine } from '../src/common/editor/engine/runtime-class.ts';
import { ENGINE_EMIT_POSITION, ENGINE_SCHEDULE_CURRENT_PLAYBACK } from '../src/common/editor/engine/runtime-symbols.ts';
import type { EngineRuntimeHost } from '../src/common/editor/engine/runtime-types.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperAutomationControllerBinding } from '../src/soundscaper/editor-automation-controller.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';
import { MockAudioBuffer, MockAudioContext } from './helpers/mock-audio-context.js';

const SAMPLE_RATE = 48_000;
const ADDRESS = { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' } as const;

for (const [label, seekFrame, action] of [
	['clock advances', null, 'release'],
	['backward seek', 40, 'release'],
	['forward seek', 90, 'release'],
	['backward seek before a mode switch', 40, 'mode'],
] as const) test(`Touch capture uses the current playback run when ${label}`, async context => {
	let project = createSoundscaperProject({ id: 'touch-playhead', sampleRate: SAMPLE_RATE,
		sources: [createAudioSource({ id: 'voice-pcm', sampleRate: SAMPLE_RATE, frameCount: SAMPLE_RATE, channelCount: 1 })],
		clips: [createAudioClip({ id: 'voice-clip', sourceId: 'voice-pcm', durationFrames: SAMPLE_RATE })],
		tracks: [createAudioTrack({ id: 'voice', clipIds: ['voice-clip'] })],
		automationLanes: [{ id: 'voice-gain', address: ADDRESS, timebase: 'absolute-samples',
			points: [{ id: 'start', position: 0, value: 0.5 }, { id: 'end', position: SAMPLE_RATE, value: 0.5 }],
			segments: [{ kind: 'hold' }] }],
	});
	const openingLane = project.automationLanes[0];
	const clock = new MockAudioContext();
	const engine = createAudioEditorEngine({ audioContextFactory: () => clock as unknown as EngineAudioContext });
	const runtime = engine as unknown as EngineRuntimeHost;
	const prepare = deferred<void>();
	const schedules: Promise<number>[] = [];
	let commits = 0;
	const binding = createSoundscaperAutomationControllerBinding({
		get project() { return project; },
		engine,
		actions: { edit: { commit(command) {
			commits++;
			project = applySoundscaperProjectCommand(project, command as AudioEditorCommand);
			return project;
		} } },
		getSnapshot: () => ({}),
		subscribe: () => () => undefined,
	});
	const schedule = runtime[ENGINE_SCHEDULE_CURRENT_PLAYBACK].bind(runtime);
	context.mock.method(runtime, ENGINE_SCHEDULE_CURRENT_PLAYBACK, (frame: number) => {
		const pending = prepare.promise.then(() => schedule(frame));
		schedules.push(pending);
		return pending;
	});
	try {
		engine.loadProject(project as unknown as EngineProject,
			new Map([['voice-pcm', new MockAudioBuffer(1, SAMPLE_RATE, SAMPLE_RATE) as unknown as AudioBuffer]]));
		await engine.play();
		binding.actions.setMode('touch', 'voice-gain');
		const observe = (frame: number) => {
			clock.currentTime = runtime.playbackStartTime + (frame + 0.25) / SAMPLE_RATE;
			assert.equal(engine.getPositionFrames(), frame);
			runtime[ENGINE_EMIT_POSITION]();
		};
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
		assert.equal(commits, seekFrame === null ? 1 : 0);
		assert.equal(binding.actions.getSnapshot().active, false);
		if (seekFrame === null) {
			assert.equal(project.automationLanes[0]?.points.find(point => point.position === 65)?.value, 0.8);
		} else {
			if (action === 'release') assert.deepEqual(released, { owner: 'lane', committed: false, result: null });
			assert.equal(project.automationLanes[0], openingLane);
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
