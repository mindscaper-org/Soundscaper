/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const NOW = '2026-08-14T11:00:00.000Z';

test('Soundscaper construction validates its shared signature map once', (context) => {
	const count = 96;
	const signatureMap = { events: createFixtureArray(count, (bar) => ({
		id: `construction-meter-${bar}`, bar, numerator: 7, denominator: 8,
	})) };
	const trim = String.prototype.trim;
	let idReads = 0;
	context.mock.method(String.prototype, 'trim', function (this: string) {
		if (this.startsWith('construction-meter-')) idReads++;
		return trim.call(this);
	});

	const project = createSoundscaperProject({ now: NOW, signatureMap });
	assert.deepEqual(project.signatureMap.events, signatureMap.events);
	// The draft normalizes and checks the new map, then the production validator admits it.
	assert.equal(idReads, 3 * count);
	idReads = 0;
	assert.equal(validateSoundscaperProject(project), true);
	assert.equal(idReads, count);
});

test('construction and saved-document validation both check production clip and master routing', () => {
	const source = { id: 'editorial-source', sampleRate: 48_000, frameCount: 48, channelCount: 1 };
	const track = { id: 'editorial-track', clipIds: ['editorial-clip'] };
	const clip = { id: 'editorial-clip', sourceId: source.id, trackId: track.id, startFrame: 0, endFrame: 48,
		sourceStartFrame: 0, sourceEndFrame: 48 };
	const options = { now: NOW, sources: [source], clips: [clip], tracks: [track] };
	const project = createSoundscaperProject(options);
	const wrongMixer = { ...project.mixer, edges: [] };
	assert.throws(() => createSoundscaperProject({ ...options, mixer: wrongMixer }), /output|assignment/u);
	assert.throws(() => validateSoundscaperProject({ ...project, mixer: wrongMixer }), /output|assignment/u);
	assert.throws(() => createSoundscaperProject({ ...options, tracks: [{ ...track, clipIds: [] }] }), /clip/u);
	assert.throws(() => validateSoundscaperProject({ ...project, tracks: [{ ...project.tracks[0], clipIds: [] }] }), /clip/u);
});

test('discarded legacy strip envelopes still participate in construction admission', () => {
	const nested = { value: undefined };
	const point = { frame: 0, value: 1, opaque: nested };
	for (const options of [{ master: { envelope: [point] } }, { tracks: [{ id: 'voice', envelope: [point] }] }]) {
		assert.throws(() => createSoundscaperProject({ now: NOW, ...options }), /JSON-serializable/u);
	}
});
