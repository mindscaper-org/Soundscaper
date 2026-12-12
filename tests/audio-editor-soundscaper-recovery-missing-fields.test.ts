/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';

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
		change !== null && typeof change === 'object' && 'path' in change && change.path === 'title'
	)));
	const recovered = result.project;
	assert.ok(validateSoundscaperProject(recovered));
	assert.notEqual(recovered.id, original.id);
	assert.equal(recovered.title, 'Recovered project (recovered)');
	assert.deepEqual(await store.loadProject(recovered.id), recovered);
});
