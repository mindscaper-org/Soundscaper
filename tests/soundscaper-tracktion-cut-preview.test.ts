/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { EngineCutPreviewRenderer } from '../src/common/editor/engine/cut-preview.ts';
import { createTracktionEditorCutPreview } from '../src/soundscaper/tracktion-editor-cut-preview.ts';
import type { TracktionEditorPlayback } from '../src/soundscaper/tracktion-editor-playback.ts';
import type { TracktionProjectCommand } from '../src/soundscaper/tracktion-project-contract.ts';
import { deferred } from './helpers/async-test-control.ts';
import { MockAudioContext } from './helpers/mock-audio-context.js';

const sampleRate = 48_000;
const selection = { startFrame: 120_000, endFrame: 150_000, trackIds: ['programme'] };
const interrupt = () => {};

function fixture(render?: EngineCutPreviewRenderer) {
	const commands: TracktionProjectCommand[] = [];
	const transitions: [string, number][] = [];
	const context = new MockAudioContext({ sampleRate });
	const starts: number[] = [];
	let opened = 0;
	let tail: Promise<unknown> = Promise.resolve();
	const playback: TracktionEditorPlayback = {
		async open() { throw new Error('Cut Preview requires a temporary Edit.'); },
		async openPreparedPcm(pcm, rate) {
			assert.equal(pcm.channels[0]?.length, 144_000);
			assert.equal(rate, sampleRate);
			return `preview-${++opened}`;
		},
		request: (async (command: TracktionProjectCommand) => {
			commands.push(command);
			return { frame: 0, playing: false, recording: false };
		}) as TracktionEditorPlayback['request'],
		async startOnCaptureClock(_session, _context, confirm) { starts.push(await confirm(48)); },
		async dispose() {},
	};
	const cut = createTracktionEditorCutPreview({ playback,
		render: render ?? (async () => ({ channels: [new Float32Array(144_000)] })),
		getProject: () => ({ sampleRate, tracks: [{ id: 'programme', type: 'audio' }] }),
		getDuration: () => 240_000,
		getContext: async () => context as unknown as AudioContext,
		getGain: () => .5,
		serialize(operation) { const result = tail.then(operation); tail = result.catch(() => undefined); return result; },
		report() {},
		transition: (state, frame) => { transitions.push([state, frame]); },
	});
	return { cut, context, starts, commands, transitions, opened: () => opened, flush: () => tail };
}

test('Tracktion Cut Preview jumps the deleted gap and resumes the same Edit at its paused frame', async () => {
	const { cut, context, starts, commands, transitions, opened, flush } = fixture();
	try {
		await cut.play(selection, interrupt);
		const audibleStart = (starts[0]! + 48) / sampleRate;
		assert.deepEqual(transitions, [['playing', 24_000]]);
		assert.deepEqual(cut.segments(), [
			{ startFrame: 24_000, endFrame: 120_000, contextStartTime: audibleStart },
			{ startFrame: 150_000, endFrame: 198_000, contextStartTime: audibleStart + 2 },
		]);
		context.currentTime = audibleStart + 2.25;
		assert.equal(cut.position(), 162_000);
		cut.halt('paused');
		assert.equal(cut.segments(), null);
		await cut.resume();
		assert.equal(opened(), 1);
		assert.deepEqual(commands.filter(({ kind }) => kind === 'seek' || kind === 'stop'), [
			{ kind: 'seek', sessionId: 'preview-1', frame: 0 },
			{ kind: 'stop', sessionId: 'preview-1' },
			{ kind: 'seek', sessionId: 'preview-1', frame: 108_000 },
		]);
		cut.halt('stopped');
		await flush();
		assert.deepEqual(commands.at(-1), { kind: 'close', sessionId: 'preview-1' });
		assert.deepEqual(transitions.slice(1), [['paused', 162_000], ['playing', 162_000], ['stopped', 24_000]]);
		await cut.play(selection, interrupt);
		cut.ended('preview-2');
		await flush();
		assert.deepEqual(transitions.at(-1), ['stopped', 198_000]);
	} finally { cut.discard(); }
});

test('stopping a pending Tracktion Cut Preview aborts the render and leaves the transport untouched', async () => {
	const rendering = deferred<AbortSignal>();
	const rendered = deferred<null>();
	const { cut, transitions, opened } = fixture(async ({ signal }) => {
		rendering.resolve(signal);
		return await rendered.promise;
	});
	const starting = cut.play(selection, interrupt);
	const signal = await rendering.promise;
	assert.equal(cut.preparing(), true);
	assert.equal(cut.halt('stopped'), true);
	assert.equal(signal.aborted, true);
	rendered.resolve(null);
	await starting;
	assert.equal(cut.preparing(), false);
	assert.equal(opened(), 0);
	assert.deepEqual(transitions, []);
});

test('a selection without an audio track leaves a running Tracktion preview in place', async () => {
	const { cut, opened } = fixture();
	try {
		await cut.play(selection, interrupt);
		await assert.rejects(cut.play({ ...selection, trackIds: ['missing'] }, () => cut.halt('paused')), /audio track/u);
		assert.notEqual(cut.segments(), null);
		assert.equal(opened(), 1);
	} finally { cut.discard(); }
});
