/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createAudioPreviewProject } from '../src/common/editor/engine/audio-preview-project.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { CROSS_PRODUCT_HANDOFF_PROVENANCE_KEY, createCrossProductHandoffProvenance } from '../src/common/transfer/cross-product-handoff-provenance.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createTracktionEditorEngine, type TracktionEditorEngineOptions } from '../src/soundscaper/tracktion-editor-engine.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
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

test('Tracktion stages the edited PCM while checking the closed sample edit receipt', () => {
	const editable = (opaqueExtensions: Record<string, unknown>) => createSoundscaperProject({
		sampleRate: 48_000,
		sources: [{ id: 'sample-edit', sampleRate: 48_000, frameCount: 96, channelCount: 1, opaqueExtensions }],
		clips: [{ id: 'clip', sourceId: 'sample-edit', timelineStartFrame: 0, durationFrames: 96 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
	});
	const project = editable({ sampleEditRevision: 2 });
	const timeline = buildLegacyTracktionEdit(project, { timelineOnly: true });
	assert.equal(timeline.media.get('sample-edit')?.source.opaqueExtensions.sampleEditRevision, 2);
	assert.throws(() => buildLegacyTracktionEdit(project), /audio source extensions/u);
	for (const annotations of [{ sampleEditRevision: '2' }, { sampleEditRevision: 2, unknownOutputProcessing: true }]) {
		assert.throws(() => buildLegacyTracktionEdit(editable(annotations), { timelineOnly: true }), /audio source extensions/u);
	}
});

test('Tracktion plays an editable copy with the same audio as the project without transfer provenance', () => {
	const project = createSoundscaperProject({
		id: 'editable-copy', sampleRate: 48_000,
		sources: [{ id: 'copied-audio', sampleRate: 48_000, frameCount: 96, channelCount: 1 }],
		clips: [{ id: 'clip', sourceId: 'copied-audio', timelineStartFrame: 0, durationFrames: 96 }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
	});
	const receipt = createCrossProductHandoffProvenance({
		invocationId: 'framescaper-copy',
		source: { schemaFamily: 'framescaper', schemaVersion: 1, projectId: 'source', sha256: '1'.repeat(64) },
		destination: { schemaFamily: 'soundscaper', schemaVersion: 1, projectId: project.id },
		reportClaimsSha256: '2'.repeat(64),
	});
	const baseline = buildLegacyTracktionEdit(project, { timelineOnly: true });
	const copied = { ...project, opaqueExtensions: { [CROSS_PRODUCT_HANDOFF_PROVENANCE_KEY]: receipt } };
	const timeline = buildLegacyTracktionEdit(copied, { timelineOnly: true });
	assert.equal(timeline.edit, baseline.edit);
	assert.deepEqual(timeline.media, baseline.media);
	assert.equal(timeline.omitMedia('copied-audio'), false);
	assert.throws(() => buildLegacyTracktionEdit(copied), /additional project editing data/u);
	for (const opaqueExtensions of [
		{ [CROSS_PRODUCT_HANDOFF_PROVENANCE_KEY]: { ...receipt, version: 2 } },
		{ ...copied.opaqueExtensions, unknownOutputProcessing: true },
	]) {
		assert.throws(() => buildLegacyTracktionEdit({ ...project, opaqueExtensions }, { timelineOnly: true }), /additional project editing data/u);
	}
});

test('renders staged macro audio with the source buffers from the loaded preview', async () => {
	const preview = createAudioPreviewProject({ sampleRate: 48_000, masterChannels: 1,
		sources: [{ id: 'input', frameCount: 16, channelCount: 1, sampleRate: 48_000 }],
		clips: [{ id: 'clip', sourceId: 'input', durationFrames: 16 }], tracks: [{ id: 'target', clipIds: ['clip'] }],
	});
	const sources = new Map<string, AudioBuffer>();
	const engine = renderingEngine({
		async renderTimeline(project, range, _signal, ...rest: unknown[]) {
			assert.equal(project, preview);
			assert.equal(range.trackId, 'target');
			assert.deepEqual(rest, [sources]);
			return { channels: [new Float32Array(16)], sampleRate: 48_000, frameCount: 16 };
		},
	});
	try {
		engine.loadProject(preview, sources);
		const rendered = await engine.renderTrack('target', { includeTrackPan: false });
		assert.ok('length' in rendered);
		assert.equal(rendered.length, 16);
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
