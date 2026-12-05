/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { crossProductHandoffReportSidecarFileName } from '../src/common/transfer/cross-product-handoff-report-sidecar.ts';
import { importTransferArchiveFiles, type TransferArchiveSource } from '../src/common/transfer/transfer-manual-import.ts';
import { archiveBytes, createFakeArchive, FakeStore } from './project-transfer-bundle-fixture.ts';
import { runtimeFor } from './project-transfer-runtime-fixture.ts';

function archiveSource(id: string): TransferArchiveSource {
	const bytes = archiveBytes({ id, title: id });
	return { name: `${id}.sscape`, byteLength: bytes.byteLength, read: async () => bytes };
}

test('invalid file selections stop before reading or publishing any project', async () => {
	const archive = createFakeArchive();
	const store = new FakeStore();
	const runtime = runtimeFor(archive);
	const file = archiveSource('First');
	let reads = 0;
	const tracked = { ...file, read: async () => { reads++; return file.read(); } };
	const offline = { ...archiveSource('Offline'), get name(): string { throw new Error('File no longer available'); } };
	const cases = [
		{ files: [tracked, { ...archiveSource('Invalid'), byteLength: -1 }], reason: /exact byteLength/u },
		{ files: [tracked, offline], reason: /exact byteLength/u },
		{ files: [tracked, tracked], reason: /selected twice/u },
		{ files: [tracked, { ...archiveSource('Unrelated'), name: 'Unrelated.txt' }], reason: /not a project archive/u },
		{ files: [tracked], maximumEntryBytes: 1, code: 'entry-too-large', reason: /Manual archive First\.sscape/u },
		{ files: [tracked, archiveSource('Second')], maximumEntries: 1, code: 'entry-limit', reason: /at most 1/u },
		{ files: [tracked, { ...archiveSource('Unrelated'), name: crossProductHandoffReportSidecarFileName('Unrelated.sscape') }], reason: /no matching selected archive/u },
	];
	for (const { files, maximumEntries, maximumEntryBytes, code, reason } of cases) {
		const result = await importTransferArchiveFiles({ runtime, store, files, maximumEntries, maximumEntryBytes });
		assert.equal(result.completed, false);
		assert.equal(result.stopped?.index, 0);
		assert.equal(result.stopped?.code, code ?? 'malformed-entry');
		assert.match(result.stopped.reason, reason);
	}
	assert.equal(reads, 0);
	assert.deepEqual(archive.inspectCalls, []);
	assert.deepEqual(await store.listProjects(), []);
});

test('invalid file-count and byte budgets fail before file selection is dispatched', async () => {
	const options = { runtime: runtimeFor(createFakeArchive()), store: new FakeStore(), files: [archiveSource('First')] };
	await assert.rejects(importTransferArchiveFiles({ ...options, maximumEntries: 0 }), /entry limit must be in/u);
	await assert.rejects(importTransferArchiveFiles({ ...options, maximumEntryBytes: 0 }), /byte limit must be in/u);
});

test('an offline report companion fails only its own archive', async () => {
	const archive = createFakeArchive();
	const store = new FakeStore();
	const first = archiveSource('First');
	const sidecar = {
		name: crossProductHandoffReportSidecarFileName(first.name), byteLength: 3,
		read: async () => { throw new Error('Offline report'); },
	};
	const result = await importTransferArchiveFiles({
		runtime: runtimeFor(archive), store, files: [first, sidecar, archiveSource('Second')],
	});
	assert.equal(result.completed, true);
	assert.deepEqual(result.entries.map(({ title, outcome, reasonCode }) => ({ title, outcome, reasonCode })), [
		{ title: 'First', outcome: 'failed', reasonCode: 'archive-unreadable' },
		{ title: 'Second', outcome: 'imported', reasonCode: null },
	]);
	assert.match(result.entries[0]!.reason ?? '', /Offline report/u);
	assert.deepEqual(archive.inspectCalls, ['Second']);
	assert.deepEqual(archive.importCalls, ['Second']);
});

test('a malformed companion stops an archive before inspection', async () => {
	const archive = createFakeArchive();
	const first = archiveSource('First');
	const result = await importTransferArchiveFiles({
		runtime: runtimeFor(archive), store: new FakeStore(), files: [first, {
			name: crossProductHandoffReportSidecarFileName(first.name),
			byteLength: 2, read: async () => new TextEncoder().encode('{}'),
		}],
	});
	assert.equal(result.stopped?.code, 'malformed-entry');
	assert.match(result.stopped.reason, /does not match its archive/u);
	assert.deepEqual(archive.inspectCalls, []);
	assert.deepEqual(archive.importCalls, []);
});

test('a file read returning the wrong representation stops before archive inspection', async () => {
	const archive = createFakeArchive();
	const malformedRead = async () => new ArrayBuffer(3) as unknown as Uint8Array;
	const result = await importTransferArchiveFiles({
		runtime: runtimeFor(archive), store: new FakeStore(), files: [{ ...archiveSource('First'), read: malformedRead }],
	});
	assert.equal(result.stopped?.code, 'malformed-entry');
	assert.match(result.stopped.reason, /did not provide Uint8Array bytes/u);
	assert.deepEqual(archive.inspectCalls, []);
});

test('a read-only result returned after inspection yields a skip and preserves the store', async () => {
	const archive = createFakeArchive();
	const store = new FakeStore();
	const runtime = {
		...runtimeFor(archive),
		importProject: async () => ({ readOnly: true, reason: 'Archived project uses unavailable features.' }),
	};
	const result = await importTransferArchiveFiles({ runtime, store, files: [archiveSource('First')] });
	assert.equal(result.completed, true);
	assert.equal(result.entries[0]?.outcome, 'skipped');
	assert.equal(result.entries[0]?.reasonCode, 'archive-read-only');
	assert.equal(result.entries[0]?.reason, 'Archived project uses unavailable features.');
	assert.deepEqual(archive.inspectCalls, ['First']);
	assert.deepEqual(await store.listProjects(), []);
});
