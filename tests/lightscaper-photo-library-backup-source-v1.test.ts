/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { capturePhotoLibraryBackupSourceV1 } from '../src/lightscaper/controller/photo-library-backup-source-v1.ts';
import { capturePhotoLibraryBackupMetadataWalkCurrentV1 } from '../src/lightscaper/controller/photo-library-backup-metadata-walk-current-v1.ts';
import { readValidatedPhotoCatalogRootV1 } from '../src/lightscaper/catalog/documents.ts';
import { savedArchiveRootV3 } from './helpers/lightscaper-saved-collection-archive-fixture.ts';

test('backup source retains the exact owning admitted canonical root and opens no original during capture', async () => {
	const canonical = readValidatedPhotoCatalogRootV1(savedArchiveRootV3(0)); let snapshots = 0, originals = 0;
	const source = await capturePhotoLibraryBackupSourceV1(canonical.id, { catalog: {
		async readSnapshot() { snapshots++; return { catalog: canonical, indexRevision: 7 }; },
		async readSummaryPage() { return { items: [], continuation: null }; },
		async loadPhoto() { assert.fail('Empty source has no photo aggregate.'); },
	}, async loadOriginal() { originals++; assert.fail('No original may open during capture.'); } });
	assert.equal(source.initial.catalog, canonical); assert.ok(Object.isFrozen(source));
	assert.equal(snapshots, 1); assert.equal(originals, 0); await source.verifyCatalog(); assert.equal(snapshots, 2);
	for await (const record of source.originals) assert.fail(`Empty catalog has no original ${record.photo.id}.`);
	assert.equal(snapshots, 3); assert.equal(originals, 0);
});

test('Current backup compares fresh catalog fences without repeatedly serializing its captured root', async () => {
	const base = savedArchiveRootV3(0);
	const canonical = readValidatedPhotoCatalogRootV1({ ...base,
		keywords: Array.from({ length: 3_000 }, (_, index) => ({
			id: `capture-${String(index).padStart(4, '0')}`, name: `Keyword ${String(index)}`, parentId: null,
		})), collections: [...base.collections, { id: 'smart', name: 'Smart', kind: 'smart', query: { kind: 'flag', value: 'pick' } }],
	});
	const equivalent = readValidatedPhotoCatalogRootV1(structuredClone(canonical));
	let current = equivalent, reads = 0, capturedSerializations = 0;
	const stringify = JSON.stringify;
	JSON.stringify = function (value: unknown, ...args: unknown[]): string {
		if (value === canonical) capturedSerializations++;
		return Reflect.apply(stringify, JSON, [value, ...args]) as string;
	};
	try {
		const walk = await capturePhotoLibraryBackupMetadataWalkCurrentV1(canonical.id, {
			async readSnapshot() { return { catalog: reads++ === 0 ? canonical : current, indexRevision: 7 }; },
			async readSummaryPage() { return { items: [], continuation: null }; },
			async loadPhoto() { assert.fail('Empty source has no photo aggregate.'); },
		}, () => { assert.fail('Empty source has no photo to admit.'); });
		for (let phase = 0; phase < 4; phase++) await walk.verifyCatalog();
		for await (const photo of walk.photos()) assert.fail(`Empty source has no photo ${photo.id}`);
		for (const changed of [
			{ ...equivalent, name: 'Changed at the same revision' },
			{ ...equivalent, folders: [{ id: 'later', name: 'Folder added', parentId: null }] },
			{ ...equivalent, keywords: equivalent.keywords.map((keyword, index) => index === 2999 ? { ...keyword, parentId: 'capture-0000' } : keyword) },
			{ ...equivalent, collections: [{ id: 'later', name: 'Collection added', kind: 'manual' }] },
			{ ...equivalent, collections: equivalent.collections.map(collection => collection.kind === 'smart'
				? { ...collection, query: { kind: 'flag', value: 'reject' } } : collection) },
		]) {
			current = readValidatedPhotoCatalogRootV1(changed);
			await assert.rejects(walk.verifyCatalog(), /revision/iu);
		}
		assert.equal(reads, 14);
		assert.equal(capturedSerializations, 0);
	} finally { JSON.stringify = stringify; }
});
