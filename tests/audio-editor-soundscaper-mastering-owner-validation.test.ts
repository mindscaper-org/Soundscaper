/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody, independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { readWavePcm } from './helpers/read-wave-pcm.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const REGION_FRAMES = 32;
const ORDER_ENTRIES = 64;

void test('repeated WAV delivery keeps the mastering order without indexing unrelated timeline owners', async context => {
	const { controller, open, store } = await audioRenderCustody(context);
	const pcm = createFixtureSamples(REGION_FRAMES * 2, (index) => index % REGION_FRAMES === 0
		? -0 : index < REGION_FRAMES ? 0.25 : -0.5);
	const source = createAudioSource({ id: 'mastered-programme', sampleRate: SAMPLE_RATE, frameCount: pcm.length,
		channelCount: 1, contentSha256: independentlyHashPcm([pcm]) });
	const clip = createAudioClip({ id: 'album-source', sourceId: source.id, durationFrames: pcm.length });
	const track = createAudioTrack({ id: 'programme', clipIds: [clip.id] });
	const sequenceId = 'original-clock';
	const alternateTimelines = createFixtureArray(128, (index) => ({ id: `alternate-timeline-${String(index)}`, trackIds: [] }));
	const unrelatedTimelineIds = new Set(alternateTimelines.map(({ id }) => id));
	const timelineAnnotations = ['part-a', 'part-b'].map((id, index) => ({
		id, kind: 'region', anchor: 'sample', sequenceId, name: id, color: 'auto', batchId: null, opaqueExtensions: {},
		startFrame: index * REGION_FRAMES, endFrame: (index + 1) * REGION_FRAMES,
	}));
	const entries = createFixtureArray(ORDER_ENTRIES, (index) => ({
		id: `track-${String(index)}`, annotationId: index % 2 === 0 ? 'part-b' : 'part-a',
		title: `Master ${String(index + 1)}`, gapBeforeFrames: 2,
		metadata: { recordingCode: `SOUND-${String(index + 1)}`, producer: 'Programme' },
	}));
	const add = Set.prototype.add;
	let normalizedEntryIds = 0;
	const expectedEntryIds = new Set(entries.map(({ id }) => id));
	const admission = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && expectedEntryIds.has(value)
			&& new Error().stack?.includes('normalizeSoundscaperMasteringSequences')) normalizedEntryIds++;
		return add.call(this, value);
	});
	let project: ReturnType<typeof createSoundscaperProject>;
	try {
		project = createSoundscaperProject({ id: 'album-structure', sampleRate: SAMPLE_RATE, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track], timelineAnnotations, primarySequenceId: sequenceId,
			sequences: [{ id: sequenceId, trackIds: [track.id] }, ...alternateTimelines], masteringSequences: [{
				id: 'album-order', sequenceId, name: 'Album order', entries, opaqueExtensions: { edition: 'Original' },
			}],
		});
	} finally { admission.mock.restore(); }
	await open(project, new Map([[source.id, [pcm]]]));
	const reopened: unknown = controller.project;
	assert.ok(validateSoundscaperProject(reopened));
	assert.deepEqual(reopened.masteringSequences, project.masteringSequences);
	const exportOnce = async () => {
		const result: unknown = await controller.actions.export.start({ format: 'wav', mode: 'mix', sampleRate: SAMPLE_RATE,
			masteringSequenceId: 'album-order', sampleFormat: 'float32', channelMapping: 'preserve', dither: 'none', includeTail: false });
		assert.ok(result && typeof result === 'object' && 'url' in result && typeof result.url === 'string');
		try {
			const response = await fetch(result.url);
			assert.equal(response.ok, true);
			return new Uint8Array(await response.arrayBuffer());
		} finally { URL.revokeObjectURL(result.url); }
	};
	let unrelatedIndexEntries = 0;
	const observed = context.mock.method(Set.prototype, 'add', function observeMasteringOwners(this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && unrelatedTimelineIds.has(value)
			&& new Error().stack?.includes('validateAdditions (')) unrelatedIndexEntries++;
		return add.call(this, value);
	});
	try {
		const first = await exportOnce();
		const repeated = await exportOnce();
		assert.deepEqual(repeated, first);
		const decoded = readWavePcm(repeated);
		assert.equal(decoded.sampleRate, SAMPLE_RATE);
		assert.equal(decoded.channels.length, 1);
		const actual = decoded.channels[0];
		assert.ok(actual);
		assert.equal(actual.length, ORDER_ENTRIES * (REGION_FRAMES + 2));
		const center = Math.fround(Math.SQRT1_2);
		for (let index = 0; index < ORDER_ENTRIES; index++) {
			const start = index * (REGION_FRAMES + 2);
			assert.equal(actual[start], 0);
			assert.equal(actual[start + 1], 0);
			const sourceLevel = index % 2 === 0 ? -0.5 : 0.25;
			assert.equal(actual[start + 3], Math.fround(Math.fround(sourceLevel * center) * center));
		}
	} finally { observed.mock.restore(); }
	assertPcmChannelsEqual(await readCustodyPcm(store, source), [pcm], 'stored signed-zero programme');
	context.diagnostic(`${String(unrelatedIndexEntries)} unrelated timeline index entries across two mastering WAV deliveries`);
	assert.equal(unrelatedIndexEntries, 0);
	assert.equal(normalizedEntryIds, ORDER_ENTRIES, 'initial project validation reuses the newly admitted immutable mastering order');
});

void test('mastering validation still checks live sequence ownership and mutable extension data', () => {
	const initial = createSoundscaperProject({ id: 'mastering-validation-control', primarySequenceId: 'working-clock',
		sequences: [{ id: 'working-clock', trackIds: [] }], masteringSequences: [{ id: 'order', name: 'Order',
			sequenceId: 'working-clock', entries: [{ id: 'cue', annotationId: 'region' }], opaqueExtensions: { provenance: { code: 'A' } },
		}],
	});
	const order = initial.masteringSequences[0];
	assert.ok(order);
	const other = createSoundscaperProject({ id: 'independent-album', primarySequenceId: 'other-clock',
		sequences: [{ id: 'other-clock', trackIds: [] }],
	});
	const flat = createSoundscaperProject({ ...initial, masteringSequences: [{ ...order, opaqueExtensions: { edition: 'Original' } }] });
	const twoOwners = createSoundscaperProject({ ...flat, sequences: [...other.sequences, ...flat.sequences],
		masteringSequences: [flat.masteringSequences[0], { ...order, id: 'alternate-order', sequenceId: 'other-clock' }],
	});
	assert.ok(validateSoundscaperProject(twoOwners));
	assert.throws(() => validateSoundscaperProject({ ...other, masteringSequences: flat.masteringSequences,
		featureRequirements: flat.featureRequirements }), /missing timeline sequence working-clock/u);
	assert.throws(() => validateSoundscaperProject({ ...flat, masteringSequences: [flat.masteringSequences[0], flat.masteringSequences[0]] }),
		/listed more than once/u);
	const extension = order.opaqueExtensions.provenance as { code: unknown };
	extension.code = Symbol('invalid mutated metadata');
	assert.throws(() => validateSoundscaperProject(initial), /JSON-serializable scalar/u);
});
