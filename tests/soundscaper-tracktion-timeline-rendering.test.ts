/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeAudacityProjectTree } from '../src/common/editor/aup4-conversion.js';
import { upgradeAudacityProjectDatabase } from '../src/common/editor/aup4-database.js';
import { createAudioPreviewProject } from '../src/common/editor/engine/audio-preview-project.ts';
import type { EngineProject } from '../src/common/editor/engine/types.ts';
import { createMidiClip, createMidiTrack } from '../src/common/editor/midi-factory.ts';
import { CROSS_PRODUCT_HANDOFF_PROVENANCE_KEY, createCrossProductHandoffProvenance } from '../src/common/transfer/cross-product-handoff-provenance.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createTracktionEditorEngine, type TracktionEditorEngineOptions } from '../src/soundscaper/tracktion-editor-engine.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { aup4NativeRichFixture } from './fixtures/aup4-native-rich.js';
import { createProject } from './helpers/audio-editor-runtime-harness.js';
import { SQL } from './helpers/aup4-database-harness.js';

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

test('Tracktion renders imported Audacity audio and keeps its round-trip records in the document', async () => {
	const database = new SQL.Database(aup4NativeRichFixture());
	try {
		const { root } = upgradeAudacityProjectDatabase(database).validation.document;
		const decoded = await decodeAudacityProjectTree(root, () => assert.fail('Timeline projection does not read samples'), { planAudio: true });
		const project = importSoundscaperAudacityProject(decoded.project);
		const unchanged = structuredClone(project);
		const timeline = buildLegacyTracktionEdit(project, { timelineOnly: true });
		assert.equal([...timeline.edit.matchAll(/<AUDIOCLIP\b/gu)].length, 5);
		assert.ok([...timeline.media.keys()].some(id => !timeline.omitMedia(id)));
		assert.deepEqual(project, unchanged);
		assert.throws(() => buildLegacyTracktionEdit(project), /additional project editing data/u);
		const unknown = (opaqueExtensions: object) => ({ ...opaqueExtensions, unknownOutputProcessing: true });
		assert.throws(() => buildLegacyTracktionEdit({ ...project, opaqueExtensions: unknown(project.opaqueExtensions as object) }, { timelineOnly: true }), /additional project editing data/u);
		assert.throws(() => buildLegacyTracktionEdit({ ...project, sources: project.sources.map(source => ({
			...source, opaqueExtensions: unknown(source.opaqueExtensions),
		})) }, { timelineOnly: true }), /audio source extensions/u);
		assert.throws(() => buildLegacyTracktionEdit({ ...project, tracks: project.tracks.map(track => ({
			...track, opaqueExtensions: unknown(track.opaqueExtensions),
		})) }, { timelineOnly: true }), /track extensions/u);
		assert.throws(() => buildLegacyTracktionEdit({ ...project, clips: project.clips.map(clip => ({
			...clip, opaqueExtensions: unknown(clip.opaqueExtensions),
		})) }, { timelineOnly: true }), /audio clip processing/u);
	} finally { database.close(); }
});

test('the saved tempo-match flag uses the canonical timing for Tracktion playback', () => {
	const project = createSoundscaperProject({ sampleRate: 48_000,
		sources: [{ id: 'audio', sampleRate: 48_000, frameCount: 48_000, channelCount: 1 }],
		clips: [{ id: 'clip', sourceId: 'audio', durationFrames: 32_000, sourceDurationFrames: 48_000, speedRatio: 1.5 }],
		tracks: [{ id: 'track', clipIds: ['clip'] }],
	});
	const withFlag = { ...project, clips: project.clips.map(clip => ({ ...clip, stretchToTempo: true })) };
	const { edit } = buildLegacyTracktionEdit(withFlag, { timelineOnly: true });
	assert.equal(edit, buildLegacyTracktionEdit(project, { timelineOnly: true }).edit);
	assert.match(edit, /<AUDIOCLIP[^>]+speed="1.5"[^>]+elastiqueMode="15"/u);
	assert.throws(() => buildLegacyTracktionEdit(withFlag), /automatic clip tempo matching/u);
});

test('Tracktion synthesizes the same MIDI notes with the tempo-match flag enabled', () => {
	const clip = createMidiClip({ id: 'notes', sourceId: 'source', sourceDurationFrames: 48_000, durationFrames: 48_000,
		notes: [{ id: 'note', pitch: 69, startFrame: 0, durationFrames: 48_000, channel: 0, velocity: 100 }] });
	const project = createSoundscaperProject({ sampleRate: 48_000, clips: [clip],
		sources: [{ id: 'source', frameCount: 48_000, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'keys', instrument: 'sine', clipIds: [clip.id] })],
	});
	const flagged = { ...project, clips: project.clips.map(clip => ({ ...clip, stretchToTempo: true })) };
	const { edit, omitMedia } = buildLegacyTracktionEdit(flagged, { timelineOnly: true });
	assert.equal(edit, buildLegacyTracktionEdit(project, { timelineOnly: true }).edit);
	assert.match(edit, /<MIDICLIP\b/u);
	assert.equal(omitMedia('source'), true);
	assert.throws(() => buildLegacyTracktionEdit(flagged), /automatic clip tempo matching/u);
});

test('Tracktion admits MIDI device setup during timeline rendering', () => {
	const clip = createMidiClip({ id: 'keys', sourceId: 'source', durationFrames: 1_024,
		notes: [{ id: 'key', pitch: 69, startFrame: 16, durationFrames: 1_000, channel: 0, velocity: 100 }],
		interchange: { tempos: [], signatures: [], events: [
			{ frame: 0, status: 0xf0, data: [0x7d, 1] }, { frame: 8, status: 0xf7, data: [2, 0xf7] },
		] } });
	const project = createSoundscaperProject({ clips: [clip],
		sources: [{ id: 'source', frameCount: 1_024, channelCount: 1 }],
		tracks: [createMidiTrack({ id: 'track', instrument: 'sine', clipIds: [clip.id] })],
	});
	const { edit, omitMedia } = buildLegacyTracktionEdit(project, { timelineOnly: true });
	assert.match(edit, /<NOTE p="69"/u);
	assert.equal(omitMedia('source'), true);
	assert.throws(() => buildLegacyTracktionEdit(project), /system or unsupported channel modes/u);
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
