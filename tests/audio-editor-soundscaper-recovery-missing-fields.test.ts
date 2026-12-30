/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { runtimeTimelineAnnotationContentRange } from '../src/common/editor/runtime-timeline-annotation-projection.ts';
import { serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { repairSoundscaperProject } from '../src/soundscaper/editor-project-recovery-repair.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

void test('managed recovery reports required fields restored into a damaged document', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const original = createSoundscaperProject({ id: 'missing-recovery-fields', title: 'Field recording' });
	await store.saveProject(original);
	const damaged: Record<string, unknown> = { ...original };
	const missing = ['title', 'sampleRate', 'tracks', 'projectBin'];
	for (const field of missing) delete damaged[field];
	store.memory.projects.set(original.id, damaged);
	const actions = createSoundscaperProjectRecoveryActions(store);
	const inspection = await actions.inspect(original.id);
	const index = inspection.candidates.findIndex(candidate => candidate.kind === 'current');
	const candidate = inspection.candidates[index];
	assert.equal(candidate?.status, 'repairable');
	const repairedFields = new Set(candidate.changes.map(change => change.path));
	for (const field of missing) assert.ok(repairedFields.has(field), `reported recovery of ${field}`);
	const copy = await actions.recover(inspection, index);
	assert.deepEqual(copy.changes, candidate.changes);
	assert.equal(copy.project.title, 'Field recording (recovered)');
	assert.deepEqual(await store.loadProject(copy.project.id), copy.project);
	assert.deepEqual(store.memory.projects.get(original.id), damaged);
});

void test('managed recovery resets an invalid zoom while preserving the saved viewport', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const track = createAudioTrack({ id: 'viewport-track' });
	const original = createSoundscaperProject({ id: 'damaged-project-zoom', tracks: [track], view: {
		scrollFrame: 12_000, playheadFrame: 21_600, pixelsPerSecond: 225, horizontalPosition: 56.25,
		verticalPosition: 84, selectedTrackIds: [track.id], panelState: { mixer: true },
	} });
	await store.saveProject(original);
	const damaged = { ...original, view: { ...original.view, zoom: 0 } };
	store.memory.projects.set(original.id, damaged);
	const recovery = createSoundscaperProjectRecoveryActions(store);
	const inspection = await recovery.inspect(original.id);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const result = await recovery.recover(inspection, 0);
	const defaults = createSoundscaperProject();
	assert.deepEqual(result.project.view, { ...original.view, zoom: defaults.view.zoom });
	assert.ok(result.changes.some(change => change.path === 'view.zoom' && change.reasonCode === 'data-reset'));
	assert.deepEqual(await store.loadProject(result.project.id), result.project);
	assert.deepEqual(store.memory.projects.get(original.id), damaged);
});

void test('managed recovery rebuilds a damaged legacy tempo projection from the saved timeline clocks', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const original = projectWithAuthoredClocks('damaged-legacy-clock');
	assert.deepEqual(runtimeTimelineAnnotationContentRange(original), { startFrame: 224_000, endFrame: 224_000 });
	await store.saveProject(original);
	const damaged = { ...original, tempo: { ...original.tempo, bpm: 120, timeSignature: { numerator: 4, denominator: 4 } } };
	store.memory.projects.set(original.id, damaged);

	const recovery = createSoundscaperProjectRecoveryActions(store);
	const inspection = await recovery.inspect(original.id);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const result = await recovery.recover(inspection, 0);
	assert.deepEqual(result.project.tempoMap, original.tempoMap);
	assert.deepEqual(result.project.signatureMap, original.signatureMap);
	assert.deepEqual(result.project.tempo, original.tempo);
	assert.deepEqual(runtimeTimelineAnnotationContentRange(result.project), { startFrame: 224_000, endFrame: 224_000 });
	assert.ok(result.changes.some(change => change.path === 'tempo' && change.reasonCode === 'data-reset'));
	assert.deepEqual(store.memory.projects.get(original.id), damaged);
});

void test('managed recovery preserves exact musical positions when the meter map is unreadable', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const original = projectWithAuthoredClocks('damaged-meter-map');
	const damaged = { ...original, signatureMap: { events: [{ id: 'start-meter', bar: 0, numerator: 3, denominator: 0 }] } };
	await store.saveProject(original);
	store.memory.projects.set(original.id, damaged);

	const recovery = createSoundscaperProjectRecoveryActions(store);
	const inspection = await recovery.inspect(original.id);
	assert.equal(inspection.candidates[0]?.status, 'repairable');
	const result = await recovery.recover(inspection, 0);
	assert.deepEqual(result.project.tempoMap, original.tempoMap);
	assert.deepEqual(runtimeTimelineAnnotationContentRange(result.project), { startFrame: 224_000, endFrame: 224_000 });
	assert.ok(result.changes.some(change => change.path === 'signatureMap' && change.reasonCode === 'data-reset'));
	assert.ok(result.changes.every(change => change.path !== 'tempoMap'));
	assert.deepEqual(await store.loadProject(result.project.id), result.project);
	assert.deepEqual(store.memory.projects.get(original.id), damaged);
});

void test('recovery retains authored meter changes when the tempo map is unreadable', () => {
	const original = projectWithAuthoredClocks('damaged-tempo-map');
	const damaged = { ...original, tempoMap: { mode: 'musical', events: [{ id: 'start-tempo', beat: { num: 0, den: 1 }, bpm: { num: 90, den: 0 } }] } };
	const { project, changes } = repairSoundscaperProject(damaged, new Set());
	assert.deepEqual(project.signatureMap, original.signatureMap);
	assert.deepEqual(project.tempo.timeSignature, { numerator: 3, denominator: 8 });
	assert.equal(project.tempo.detected, true);
	assert.ok(changes.some(change => change.path === 'tempoMap' && change.reasonCode === 'data-reset'));
	assert.ok(changes.every(change => change.path !== 'signatureMap'));
});

function projectWithAuthoredClocks(id: string) {
	const base = createSoundscaperProject({ id });
	return createSoundscaperProject({ ...base,
		tempo: { ...base.tempo, detected: true },
		tempoMap: { events: [{ id: 'start-tempo', beat: 0, bpm: 90 }, { id: 'slow-down', beat: 4, bpm: 60 }] },
		signatureMap: { events: [{ id: 'start-meter', bar: 0, numerator: 3, denominator: 8 },
			{ id: 'later-meter', bar: 4, numerator: 7, denominator: 8 }] },
		timelineAnnotations: [{ id: 'musical-marker', sequenceId: base.primarySequenceId, kind: 'marker', anchor: 'musical',
			positionBeat: { num: 6, den: 1 }, name: 'Change', color: 'blue', batchId: null, opaqueExtensions: {} }],
	});
}

void test('archive recovery publishes a copy when a missing title is the only damage', async context => {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const runtime = createSoundscaperScapeNativeRuntime();
	const original = createSoundscaperProject({ id: 'archive-missing-title', title: 'Field recording' });
	const exported = await runtime.exportScapeProject(original, store);
	const damaged: Record<string, unknown> = { ...original };
	delete damaged.title;
	const encoder = new TextEncoder();
	const project = encoder.encode(serializeScapeProjectDocument(damaged));
	const manifest = { ...exported.manifest, project: { ...exported.manifest.project, size: project.length,
		sha256: digestBytes(project) } };
	const writer = new ZipWriter(new BlobWriter(), { level: 0 });
	await writer.add('project.json', new Uint8ArrayReader(project));
	await writer.add('manifest.json', new Uint8ArrayReader(encoder.encode(JSON.stringify(manifest))));
	const archive = await writer.close();
	const result = await runtime.importScapeProject(archive, store, { recover: true });
	const changes: unknown = result.recoveryChanges;
	assert.ok(Array.isArray(changes) && changes.some((change: unknown) => (
		isObjectValue(change) && 'path' in change && change.path === 'title'
	)));
	const recovered = result.project;
	assert.ok(validateSoundscaperProject(recovered));
	assert.notEqual(recovered.id, original.id);
	assert.equal(recovered.title, 'Recovered project (recovered)');
	assert.deepEqual(await store.loadProject(recovered.id), recovered);
});
