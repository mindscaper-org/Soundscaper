/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createTracktionEditorEngine, type TracktionEditorPlayback } from '../src/soundscaper/tracktion-editor-engine.ts';
import type { TracktionProjectCommand, TracktionTransportObservation } from '../src/soundscaper/tracktion-project-contract.ts';
import { createProject } from './helpers/audio-editor-runtime-harness.js';

const sessionId = 'tracktion-transport';

function fixture() {
	let cursor = 0;
	let playing = false;
	let playbackEnded: ((session: string, observation: TracktionTransportObservation) => void) | undefined;
	const commands: TracktionProjectCommand[] = [];
	const request = async (command: TracktionProjectCommand) => {
		commands.push(command);
		if (command.kind === 'seek' || command.kind === 'play') cursor = command.frame;
		if (command.kind === 'playSelection') cursor = command.start;
		if (command.kind === 'play' || command.kind === 'playSelection') playing = true;
		if (command.kind === 'stop') playing = false;
		// The playing device may already have advanced when its start reply arrives.
		return { ready: true, recording: false, playing, frame: command.kind === 'play' ? cursor + 128 : cursor };
	};
	const playback: TracktionEditorPlayback = {
		request: request as TracktionEditorPlayback['request'],
		open: async () => sessionId,
		dispose: async () => {},
		onPlaybackEnded(listener) { playbackEnded = listener; return () => { playbackEnded = undefined; }; },
	};
	const states: string[] = [];
	const engine = createTracktionEditorEngine({ onState: (state) => { states.push(state); } }, playback);
	engine.loadProject(createProject() as unknown as Parameters<typeof engine.loadProject>[0], new Map());
	return { engine, commands, states, end(frame: number) {
		cursor = frame;
		playing = false;
		playbackEnded?.(sessionId, { frame, playing, recording: false });
	} };
}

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
