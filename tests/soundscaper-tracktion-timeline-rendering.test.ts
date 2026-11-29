/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createTracktionEditorEngine, type TracktionEditorEngineOptions } from '../src/soundscaper/tracktion-editor-engine.ts';
import { createProject } from './helpers/audio-editor-runtime-harness.js';

function renderingEngine(options: TracktionEditorEngineOptions) {
	const engine = createTracktionEditorEngine(options, {
		async open() { throw new Error('Rendering uses the independent Tracktion render session.'); },
		async request() { throw new Error('Rendering does not send transport commands.'); },
		async dispose() {},
	});
	return engine.loadProject(createProject() as unknown as EngineProject);
}

test('timeline rendering streams only Tracktion PCM and never calls the legacy renderer', async () => {
	const engine = renderingEngine({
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
		assert.ok('length' in rendered && 'numberOfChannels' in rendered);
		assert.equal(rendered.length, 5);
		assert.equal(rendered.numberOfChannels, 1);
		assert.ok('getChannelData' in rendered && typeof rendered.getChannelData === 'function');
		assert.equal(rendered.getChannelData(0), rendered.channels[0]);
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
	const engine = renderingEngine({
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
	const engine = renderingEngine({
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
