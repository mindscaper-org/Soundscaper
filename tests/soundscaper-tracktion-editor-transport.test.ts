/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { secondsToSampleFrame } from '../src/common/editor/timeline-time.ts';
import { createTracktionEditorEngine, type TracktionEditorEngineOptions, type TracktionEditorPlayback } from '../src/soundscaper/tracktion-editor-engine.ts';
import type { TracktionProjectCommand, TracktionTransportObservation } from '../src/soundscaper/tracktion-project-contract.ts';
import { deferred } from './helpers/async-test-control.ts';
import { createProject } from './helpers/audio-editor-runtime-harness.js';
import { MockAudioContext } from './helpers/mock-audio-context.js';

const sessionId = 'tracktion-transport';

function fixture(options: TracktionEditorEngineOptions = {}, { prepareOutput, refuseFirstSelection = false, canOpen = () => true,
	refreshPlayingProject, refreshStoppedProject, startOnCaptureClock, separateCaptureClockSession }: {
	prepareOutput?: () => Promise<void>;
	refuseFirstSelection?: boolean;
	canOpen?: () => boolean;
	refreshPlayingProject?: (project: EngineProject, session: string) => Promise<boolean>;
	refreshStoppedProject?: (project: EngineProject, session: string) => Promise<boolean>;
	startOnCaptureClock?: TracktionEditorPlayback['startOnCaptureClock'];
	separateCaptureClockSession?: true;
} = {}) {
	let cursor = 0;
	let playing = false;
	let playbackEnded: ((session: string, observation: TracktionTransportObservation) => void) | undefined;
	const commands: TracktionProjectCommand[] = [];
	const rates: (number | undefined)[] = [];
	const request = async (command: TracktionProjectCommand) => {
		commands.push(command);
		if (command.kind === 'prepareOutput') await prepareOutput?.();
		if (command.kind === 'playSelection' && refuseFirstSelection) {
			refuseFirstSelection = false;
			return { ready: false, recording: false, playing: false, frame: cursor };
		}
		if (command.kind === 'seek' || command.kind === 'play') cursor = command.frame;
		if (command.kind === 'playSelection') cursor = command.start;
		if (command.kind === 'play' || command.kind === 'playSelection') playing = true;
		if (command.kind === 'stop') playing = false;
		// The playing device may already have advanced when its start reply arrives.
		return { ready: true, recording: false, playing, frame: command.kind === 'play' ? cursor + 128 : cursor };
	};
	const playback: TracktionEditorPlayback = {
		...(refreshPlayingProject && { refreshPlayingProject }),
		...(refreshStoppedProject && { refreshStoppedProject }),
		...(startOnCaptureClock && { startOnCaptureClock }),
		...(separateCaptureClockSession && { separateCaptureClockSession }),
		request: request as TracktionEditorPlayback['request'],
		open: async (_project, _signal, rate) => { rates.push(rate); return canOpen() ? sessionId : null; },
		dispose: async () => {},
		onPlaybackEnded(listener) { playbackEnded = listener; return () => { playbackEnded = undefined; }; },
	};
	const states: string[] = [];
	const engine = createTracktionEditorEngine({ ...options, onState: (state) => { states.push(state); } }, playback);
	const project = createProject() as unknown as Parameters<typeof engine.loadProject>[0];
	engine.loadProject(project, new Map());
	return { engine, commands, rates, states, project, end(frame: number) {
		cursor = frame;
		playing = false;
		playbackEnded?.(sessionId, { frame, playing, recording: false });
	} };
}

test('Tracktion reports graph latency during recorder confirmation and schedules the exact accepted frame', async () => {
	const context = new MockAudioContext();
	const scheduled: number[] = [];
	const latency = 257;
	const { engine, commands } = fixture({ audioContextFactory: () => context as unknown as AudioContext }, {
		async startOnCaptureClock(session, clock, confirm) {
			assert.equal(session, sessionId);
			assert.equal(clock, context);
			scheduled.push(await confirm(latency));
		},
	});
	try {
		engine.setPlayRange({ startFrame: 0, endFrame: 120 });
		const movedFrames = 19;
		const started = await engine.playAt(.3761537, 320, async time => {
			assert.equal(engine.getPlaybackGraphLatencyFrames(), latency);
			assert.equal(secondsToSampleFrame(time, 48_000, 'enclosingEnd'), 18_057);
			// The recorder can move the start by an integer sample delta.
			return time + movedFrames / 48_000;
		});
		assert.deepEqual(commands.filter(({ kind }) => kind === 'seek'), [{ kind: 'seek', sessionId, frame: 320 }]);
		assert.deepEqual(scheduled, [18_057 + movedFrames]);
		assert.equal(started, scheduled[0]! / 48_000);
		assert.equal(engine.getPlaybackAudibleStartTime(), started + latency / 48_000);
		engine.pause();
		assert.equal(engine.getPlaybackAudibleStartTime(), null);
		assert.equal(engine.requiresClockedRecordingResume?.(), true);
	} finally { await engine.dispose(); }
});

for (const platform of ['desktop', 'browser']) test(`${platform} regular Play and rate-mismatched capture use the correct Tracktion Edit`, async () => {
	const context = new MockAudioContext({ sampleRate: 44_100 });
	const { engine, commands, rates } = fixture({ audioContextFactory: () => context as unknown as AudioContext }, {
		...(platform === 'desktop' && { separateCaptureClockSession: true }),
		async startOnCaptureClock(_session, clock, confirm) {
			assert.equal(clock.sampleRate, 44_100);
			await confirm(0);
		},
	});
	try {
		await engine.play();
		engine.stop();
		assert.equal(rates.length, 1);
		await engine.playAt(.25, 120);
		assert.equal(rates.length, 2);
		engine.pause();
		await engine.play({ onBeforeStart: async time => time });
		assert.equal(rates.length, 2);
		engine.stop();
		await engine.play();
		assert.equal(rates.length, 3);
		assert.equal(commands.filter(({ kind }) => kind === 'prepareOutput').length, 2);
	} finally { await engine.dispose(); }
});

test('an edit accepted by the running Tracktion session keeps its transport and original stop point', async () => {
	const refreshing = deferred<EngineProject>();
	const acknowledge = deferred<boolean>();
	const { engine, project, rates, commands, states } = fixture({}, { async refreshPlayingProject(next, session) {
		assert.equal(session, sessionId);
		refreshing.resolve(next);
		return await acknowledge.promise;
	} });
	try {
		assert.ok(project);
		engine.seek(4_800);
		await engine.play();
		engine.seek(12_000);
		const replacement = { ...project };
		const applied = engine.applyProject(replacement, new Map());
		await Promise.race([refreshing.promise, applied]);
		assert.equal(engine.getState().state, 'playing');
		assert.deepEqual(rates, [undefined]);
		assert.deepEqual(commands.filter(({ kind }) => kind === 'play' || kind === 'stop').map(({ kind }) => kind), ['play']);
		acknowledge.resolve(true);
		await applied;
		assert.equal(await refreshing.promise, replacement);
		assert.equal(engine.getPositionFrames(), 12_000);
		assert.equal(states.includes('paused'), false);
		engine.stop();
		assert.equal(engine.getPositionFrames(), 4_800);
	} finally { acknowledge.resolve(false); await engine.dispose(); }
});

test('Stop and Play while a live Tracktion edit is pending start the updated edit once', async () => {
	const refreshing = deferred<void>();
	const acknowledge = deferred<boolean>();
	const { engine, project, rates, commands } = fixture({}, { async refreshPlayingProject() {
		refreshing.resolve();
		return await acknowledge.promise;
	} });
	try {
		assert.ok(project);
		await engine.play();
		const applied = engine.applyProject({ ...project }, new Map());
		await refreshing.promise;
		engine.stop();
		const restarted = engine.play();
		acknowledge.resolve(true);
		await Promise.all([applied, restarted]);
		assert.equal(engine.getState().state, 'playing');
		assert.deepEqual(rates, [undefined]);
		assert.deepEqual(commands.filter(({ kind }) => kind === 'play' || kind === 'stop').map(({ kind }) => kind),
			['play', 'stop', 'play']);
	} finally { acknowledge.resolve(false); await engine.dispose(); }
});

test('a live edit that Tracktion cannot stage stops playback and retains the edited document', async () => {
	let supported = true;
	const { engine, project, commands } = fixture({
		audioContextFactory: () => { throw new Error('The timeline must not start a Web Audio graph'); },
	}, { canOpen: () => supported });
	try {
		assert.ok(project);
		await engine.play();
		engine.seek(12_000);
		supported = false;
		const replacement = { ...project, master: { ...project.master, gain: .5 } };
		await assert.rejects(engine.applyProject(replacement, new Map()), /Tracktion/u);
		assert.equal(engine.getState().state, 'stopped');
		assert.equal(engine.getPositionFrames(), 12_000);
		supported = true;
		await engine.play();
		assert.deepEqual(commands.filter(({ kind }) => kind === 'play' || kind === 'stop').map(({ kind }) => kind),
			['play', 'stop', 'play']);
	} finally { await engine.dispose(); }
});

test('an edit accepted by the stopped Tracktion session reuses native media at replay', async () => {
	const refreshed: EngineProject[] = [];
	const { engine, project, rates } = fixture({}, { async refreshStoppedProject(next, session) {
		assert.equal(session, sessionId);
		refreshed.push(next);
		return true;
	} });
	try {
		assert.ok(project);
		await engine.play();
		engine.stop();
		const replacement = { ...project };
		await engine.applyProject(replacement, new Map());
		await engine.play();
		assert.equal(engine.getState().state, 'playing');
		assert.deepEqual(refreshed, [replacement]);
		assert.deepEqual(rates, [undefined]);
	} finally { await engine.dispose(); }
});

test('a Tracktion rejection reaches Play and Scrub without opening a Web Audio context', async () => {
	const { engine } = fixture({
		audioContextFactory: () => { throw new Error('The timeline must not start a Web Audio graph'); },
	}, { canOpen: () => false });
	try {
		await assert.rejects(engine.play(), /Tracktion/u);
		await assert.rejects(engine.playAtSpeed(1.5), /Tracktion/u);
		assert.equal(engine.getState().state, 'stopped');
		await assert.rejects(engine.scrub(12_000), /Tracktion/u);
		await assert.rejects(engine.playAt(1, 128), /Tracktion/u);
	} finally { await engine.dispose(); }
});

test('unsupported cut and pitch-preserving renders surface the Tracktion error before opening a Web Audio context', async () => {
	const { engine } = fixture({ audioContextFactory: () => { throw new Error('The timeline must not start a Web Audio graph'); },
		cutPreviewRenderer: async () => null, preparedSpeedRenderer: async () => null });
	try {
		await assert.rejects(engine.playCutPreview({ startFrame: 1200, endFrame: 2400 }), /Tracktion/u);
		await assert.rejects(engine.playAtSpeed(1.5, { preservePitch: true,
			pitchPreserver: async () => { throw new Error('The renderer must use Tracktion'); },
		}), /Tracktion/u);
	} finally { await engine.dispose(); }
});

test('timeline rendering streams only Tracktion PCM and never calls the legacy renderer', async () => {
	const { engine } = fixture({
		offlineAudioContextFactory: null,
		softwareRenderer: async () => { throw new Error('The legacy renderer must not run'); },
		async renderTimeline(_project, range) {
			assert.equal(range.outputFrames, 5);
			return { channels: [Float32Array.of(1, 2, 3, 4, 5)], sampleRate: 48_000, frameCount: 5 };
		},
	});
	try {
		const range = { startFrame: 40, endFrame: 45 };
		const rendered = await engine.renderMix(range);
		assert.ok('channels' in rendered);
		assert.deepEqual(rendered.channels, [Float32Array.of(1, 2, 3, 4, 5)]);
		const offsets: number[] = [];
		const samples: number[] = [];
		const result = await engine.renderMixToSink({ ...range, chunkFrames: 2, sink: (channels, metadata) => {
			offsets.push(metadata.frameOffset!);
			samples.push(...channels[0]!);
		} });
		assert.deepEqual(result, { sampleRate: 48_000, channelCount: 1, frameCount: 5, chunkCount: 3 });
		assert.deepEqual(offsets, [0, 2, 4]);
		assert.deepEqual(samples, [1, 2, 3, 4, 5]);
	} finally { await engine.dispose(); }
});

test('a rejected Tracktion render reaches the caller without a legacy render', async () => {
	const { engine } = fixture({
		offlineAudioContextFactory: null,
		softwareRenderer: async () => { throw new Error('The legacy renderer must not run'); },
		renderTimeline: async () => null,
	});
	try {
		await assert.rejects(engine.renderMix({ startFrame: 0, endFrame: 120 }), /Tracktion/u);
		await assert.rejects(engine.renderMixToSink({ startFrame: 0, endFrame: 120, sink: () => {} }), /Tracktion/u);
	} finally { await engine.dispose(); }
});

test('an aborted native render stream releases its Tracktion file', async () => {
	let released = false;
	const abort = new AbortController();
	const { engine } = fixture({
		async openTimelineRenderStream() {
			return {
				sampleRate: 48_000, frameCount: 4,
				chunks: (async function* () { yield [Float32Array.of(1, 2, 3, 4)]; })(),
				async dispose() { released = true; },
			};
		},
		renderTimeline: async () => { throw new Error('The native file already has the audio'); },
	});
	try {
		await assert.rejects(engine.renderMixToSink({
			startFrame: 0, endFrame: 4, chunkFrames: 2, signal: abort.signal,
			sink: (channels) => {
				assert.deepEqual(channels, [Float32Array.of(1, 2)]);
				abort.abort();
			},
		}), { name: 'AbortError' });
		assert.equal(released, true);
	} finally { await engine.dispose(); }
});

test('Tracktion scrubbing auditions the latest cursor, keeps it paused and reuses the Edit for Play', async () => {
	const preparing = deferred<void>();
	const output = deferred<void>();
	const { engine, commands, rates, end } = fixture({ monotonicNow: () => 0 }, { async prepareOutput() {
		preparing.resolve();
		await output.promise;
	} });
	try {
		const first = engine.scrub(1000);
		await preparing.promise;
		assert.equal(await engine.scrub(24_000), 24_000);
		output.resolve();
		assert.equal(await first, 24_000);
		assert.deepEqual(commands.find(({ kind }) => kind === 'playSelection'), {
			kind: 'playSelection', sessionId, start: 24_000, end: 26_400,
		});
		end(26_400);
		assert.equal(engine.endScrub(), 24_000);
		assert.equal(engine.getState().state, 'paused');
		await engine.play();
		assert.deepEqual(commands.filter(({ kind }) => kind === 'stop' || kind === 'play').slice(-2), [
			{ kind: 'stop', sessionId }, { kind: 'play', sessionId, frame: 24_000 },
		]);
		assert.deepEqual(rates, [undefined]);
	} finally { output.resolve(); await engine.dispose(); }
});

test('releasing a scrub while Tracktion prepares output cancels its pending audio', async () => {
	const preparing = deferred<void>();
	const output = deferred<void>();
	const { engine, commands } = fixture({}, { async prepareOutput() {
		preparing.resolve();
		await output.promise;
	} });
	try {
		const first = engine.scrub(9000);
		await preparing.promise;
		assert.equal(engine.endScrub(), 9000);
		output.resolve();
		assert.equal(await first, 9000);
		assert.equal(commands.some(({ kind }) => kind === 'playSelection'), false);
	} finally { output.resolve(); await engine.dispose(); }
});

test('a Tracktion proxy becoming unready at Play is prepared again for the same scrub', async () => {
	const { engine, commands } = fixture({}, { refuseFirstSelection: true });
	try {
		assert.equal(await engine.scrub(25_000), 25_000);
		assert.deepEqual(commands.map(({ kind }) => kind), ['setPlaybackMonitoring', 'prepareOutput', 'playSelection', 'prepareOutput', 'playSelection']);
		const selections = commands.filter(({ kind }) => kind === 'playSelection');
		assert.deepEqual(selections, [
			{ kind: 'playSelection', sessionId, start: 25_000, end: 27_400 },
			{ kind: 'playSelection', sessionId, start: 25_000, end: 27_400 },
		]);
	} finally { await engine.dispose(); }
});

test('starting a scrub during Play stops the running device and preserves the saved loop', async () => {
	const { engine, commands, rates } = fixture();
	try {
		engine.setLoop({ enabled: true, startFrame: 10_000, endFrame: 20_000 });
		await engine.play();
		await engine.scrub(25_000);
		assert.deepEqual(commands.filter(({ kind }) => kind === 'play' || kind === 'stop' || kind === 'playSelection'), [
			{ kind: 'play', sessionId, frame: 10_000 }, { kind: 'stop', sessionId },
			{ kind: 'playSelection', sessionId, start: 25_000, end: 27_400 },
		]);
		assert.equal(engine.getState().state, 'paused');
		assert.equal(engine.endScrub(), 25_000);
		assert.deepEqual(engine.getState().loop, { enabled: true, startFrame: 10_000, endFrame: 20_000 });
		assert.deepEqual(rates, [undefined]);
	} finally { await engine.dispose(); }
});

test('Tracktion owns the metronome and listening gain for rate-changed playback', async () => {
	const { engine, commands } = fixture();
	try {
		assert.equal(engine.setPlaybackMetronome?.(true), false);
		engine.setPlaybackGain(.4);
		await engine.playAtSpeed(2, { clockedStart: true });
		assert.equal(engine.getState().playbackMode, 'naive');
		assert.equal(engine.setPlaybackMetronome?.(false), true);
		engine.setPlaybackGain(0);
		const settings = commands.filter(({ kind }) => kind === 'setPlaybackMonitoring');
		assert.deepEqual(settings, [
			{ kind: 'setPlaybackMonitoring', sessionId, enabled: true, gain: .4, rate: 2 },
			{ kind: 'setPlaybackMonitoring', sessionId, enabled: false, gain: .4, rate: 2 },
			{ kind: 'setPlaybackMonitoring', sessionId, enabled: false, gain: 0, rate: 2 },
		]);
		assert.ok(commands.indexOf(settings[0]!) < commands.findIndex(({ kind }) => kind === 'play'));
		engine.pause();
		assert.equal(engine.setPlaybackMetronome?.(true), false);
		await engine.scrub(20_000);
		assert.deepEqual(commands.filter(({ kind }) => kind === 'setPlaybackMonitoring').at(-1),
			{ kind: 'setPlaybackMonitoring', sessionId, enabled: false, gain: 0, rate: 1 });
	} finally { await engine.dispose(); }
});

test('varispeed maps loops, seek, pause, stop and natural completion to the authored timeline', async () => {
	const { engine, commands, rates, end } = fixture();
	try {
		engine.setLoop({ enabled: true, startFrame: 12_000, endFrame: 24_000 });
		await engine.playAtSpeed(0.75);
		assert.equal(engine.getState().playbackMode, 'naive');
		assert.equal(engine.getState().playbackRate, 0.75);
		assert.deepEqual(commands.find(({ kind }) => kind === 'setLoop'), {
			kind: 'setLoop', sessionId, enabled: true, start: 16_000, end: 32_000,
		});
		engine.seek(18_000);
		engine.pause();
		assert.equal(engine.getPositionFrames(), 18_000);
		await engine.playAtSpeed(0.75);
		engine.stop();
		assert.equal(engine.getPositionFrames(), 12_000);
		assert.deepEqual(commands.flatMap((command) => command.kind === 'play' ? [command.frame] : []), [16_000, 24_000]);
		assert.deepEqual(rates, [0.75], 'Pause reuses the projected Edit');
		engine.setLoop({ enabled: false, startFrame: 12_000, endFrame: 24_000 });
		await engine.playAtSpeed(3);
		const duration = engine.getState().durationFrames;
		end(Math.round(duration / 3));
		assert.equal(engine.getPositionFrames(), duration);
		await engine.play();
		assert.equal(engine.getState().playbackMode, 'normal');
		assert.deepEqual(rates, [0.75, 3, undefined], 'a different rate stages a new playback Edit');
	} finally { await engine.dispose(); }
});

test('Play at Speed at unity still requests speed projection admission', async () => {
	const { engine, rates } = fixture();
	try {
		await engine.playAtSpeed(1);
		assert.deepEqual(rates, [1]);
	} finally { await engine.dispose(); }
});

test('an edit during Tracktion Play Selection keeps its stop boundary and playback origin', async () => {
	const { engine, commands, project } = fixture();
	try {
		assert.ok(project);
		engine.setPlayRange({ startFrame: 9_000, endFrame: 30_000 });
		engine.seek(12_000);
		await engine.play();
		engine.seek(20_000);
		await engine.applyProject({ ...project, master: { ...project.master, gain: 0.5 } }, new Map());
		assert.equal(engine.getState().state, 'playing');
		assert.equal(engine.getPositionFrames(), 20_000);
		assert.deepEqual(commands.filter(({ kind }) => kind === 'playSelection'), [
			{ kind: 'playSelection', sessionId, start: 12_000, end: 30_000 },
			{ kind: 'playSelection', sessionId, start: 20_000, end: 30_000 },
		]);
		engine.stop();
		assert.equal(engine.getPositionFrames(), 12_000);
	} finally { await engine.dispose(); }
});

test('an edit during Tracktion varispeed stages the new mix at the same rate and cursor', async () => {
	const { engine, commands, rates, project } = fixture();
	try {
		assert.ok(project);
		engine.seek(12_000);
		await engine.playAtSpeed(1.5);
		engine.seek(18_000);
		await engine.applyProject({ ...project, master: { ...project.master, gain: 0.5 } }, new Map());
		assert.equal(engine.getState().state, 'playing');
		assert.equal(engine.getState().playbackRate, 1.5);
		assert.equal(engine.getPositionFrames(), 18_000);
		assert.deepEqual(rates, [1.5, 1.5]);
		assert.deepEqual(commands.flatMap((command) => command.kind === 'play' ? [command.frame] : []), [8_000, 12_000]);
		engine.stop();
		assert.equal(engine.getPositionFrames(), 12_000);
	} finally { await engine.dispose(); }
});

test('an edit during pitch-preserving playback gives Tracktion the new document for the replacement mix', async () => {
	const context = new MockAudioContext();
	const rendered: { project: EngineProject; playbackRate: number }[] = [];
	const { engine, project, commands } = fixture({
		audioContextFactory: () => context as unknown as AudioContext,
		preparedSpeedRenderer: async ({ project, endFrame, playbackRate }) => {
			rendered.push({ project, playbackRate });
			const output = Math.round(endFrame / playbackRate);
			return { channels: [new Float32Array(output), new Float32Array(output)] };
		},
	});
	try {
		assert.ok(project);
		const replacement = { ...project, master: { ...project.master, gain: 0.5 } };
		await engine.playAtSpeed(2, {
			preservePitch: true,
			pitchPreserver: async () => { throw new Error('Tracktion already prepared the pitch-preserving mix'); },
		});
		await engine.play();
		assert.deepEqual(commands, [], 'Play does not start a second audio graph during a buffered audition');
		context.currentTime = 0.2;
		await engine.applyProject(replacement, new Map());
		assert.equal(engine.getState().state, 'playing');
		assert.equal(engine.getState().playbackMode, 'staffpad');
		assert.deepEqual(rendered, [{ project, playbackRate: 2 }, { project: replacement, playbackRate: 2 }]);
	} finally { await engine.dispose(); }
});

test('Stop from the Soundscaper editor returns to the Tracktion play origin after pause and resume', async () => {
	const { engine, commands, states } = fixture();
	try {
		engine.seek(12_000);
		await engine.play();
		engine.seek(19_000);
		engine.pause();
		assert.equal(engine.getState().state, 'paused');
		assert.equal(engine.getPositionFrames(), 19_000);
		await engine.play();
		assert.equal(engine.getPositionFrames(), 19_000);
		engine.seek(24_000);
		engine.stop();
		assert.equal(engine.getState().state, 'stopped');
		assert.equal(engine.getPositionFrames(), 12_000);
		assert.deepEqual(states.slice(-4), ['playing', 'paused', 'playing', 'stopped']);
		assert.deepEqual(commands.filter((command) => command.kind === 'play').map(({ frame }) => frame), [12_000, 19_000]);
	} finally { await engine.dispose(); }
});

test('Natural Tracktion completion and a stopped editor retain the current cursor', async () => {
	const { engine, end } = fixture();
	try {
		engine.setPlayRange({ startFrame: 12_000, endFrame: 24_000, overrideLoop: true });
		await engine.play();
		end(24_000);
		assert.equal(engine.getState().state, 'stopped');
		assert.equal(engine.getPositionFrames(), 24_000);
		engine.seek(20_000);
		engine.stop();
		assert.equal(engine.getPositionFrames(), 20_000);
	} finally { await engine.dispose(); }
});

test('Seeking while paused starts a new Tracktion play origin', async () => {
	const { engine } = fixture();
	try {
		engine.seek(12_000);
		await engine.play();
		engine.pause();
		engine.seek(18_000);
		assert.equal(engine.getState().state, 'paused');
		await engine.play();
		engine.seek(24_000);
		engine.pause();
		engine.stop();
		assert.equal(engine.getPositionFrames(), 18_000);
	} finally { await engine.dispose(); }
});
