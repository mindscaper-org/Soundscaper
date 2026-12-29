/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { renameSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { acquireSoundscaperDeliveryWriterLease, releaseSoundscaperDeliveryWriterLease, type SoundscaperDeliveryWriterLease } from '../desktop/soundscaper-delivery-database.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { validateSoundscaperDeliveryResultV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { deferred, settle } from './helpers/async-test-control.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('startup requeues a delivery interrupted before linking without loading its unused receipt', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-unlinked-receipt-'));
	const output = join(root, 'outputs');
	const staging = join(root, 'private');
	const databasePath = join(root, 'delivery.sqlite');
	let now = 1_000;
	const filesystem = createSoundscaperDeliveryFilesystemFixture(staging);
	const start = () => SoundscaperDeliveryService.start({ databasePath, filesystem, now: () => now, readProjectIdentity: () => PROJECT });
	let service: SoundscaperDeliveryService | undefined;
	try {
		await mkdir(output);
		service = await start();
		using database = new DatabaseSync(databasePath);
		const { grantId } = await service.authorizeRoot(output);
		const request = deliveryDescription(grantId);
		const current = authority(request);
		const { jobId } = await service.enqueue(request, null, admission(request));
		const claim = await service.claimNext(current, jobId);
		assert.ok(claim);
		await sealDelivery(service, claim.claimId);
		const expected = result(request, 4, undefined, 'preflight.wav');
		const report = {
			...expected.report,
			items: createFixtureArray(192, (clip) => ({
				code: 'verified-source', severity: 'info' as const, disposition: 'preserved' as const,
				scope: { clip }, data: { details: 'The prepared delivery checked this source before the interrupted link.' },
			})),
			counts: { preserved: 192, missing: 0, converted: 0, omitted: 0 },
		};
		let replacement: SoundscaperDeliveryWriterLease | undefined;
		await assert.rejects(service.complete({ claimId: claim.claimId, report, currentAuthority: current,
			revalidateAuthority() {
				now = 31_001;
				replacement = acquireSoundscaperDeliveryWriterLease(database, {
					leaseId: 'unlinked-receipt-successor', instanceId: 'unlinked-receipt-successor', processId: process.pid, nowMs: now,
				});
				return current;
			},
		}), /fenced|taken over/u);
		assert.ok(replacement);
		await service.close();
		assert.equal(releaseSoundscaperDeliveryWriterLease(database, replacement), true);
		const journal = database.prepare('SELECT phase, result_json FROM delivery_publication_journal WHERE job_id = ?');
		const saved = journal.get(jobId);
		assert.equal(saved?.phase, 'prepared');
		assert.ok(Buffer.byteLength(String(saved.result_json)) > 30_000);
		assert.deepEqual(await readdir(output), []);
		assert.equal((await readdir(staging)).length, 1);

		let receiptBytes = 0;
		const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
		const probe = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
			const row = get.call(this, ...args);
			if (this.sourceSQL.includes('FROM delivery_publication_journal') && typeof row?.result_json === 'string') {
				receiptBytes += Buffer.byteLength(row.result_json);
			}
			return row;
		});
		service = await start().finally(() => probe.mock.restore());
		const requeued = service.list({ currentProjectIdentity: current.projectIdentity }).entries[0];
		assert.equal(requeued?.state, 'queued');
		assert.deepEqual(requeued.reportHistory, []);
		assert.equal(journal.get(jobId), undefined);
		assert.deepEqual(await readdir(staging), []);
		const retry = await service.claimNext(current, jobId);
		assert.ok(retry);
		await sealDelivery(service, retry.claimId);
		const finished = await completeDelivery(service, retry);
		assert.equal(finished.attempt, 2);
		assert.deepEqual(finished.result, expected);
		assert.equal(receiptBytes, 0, 'startup only needs the final filename until it finds an output');
	} finally {
		try { await service?.close(); } finally { await rm(root, { force: true, recursive: true }); }
	}
});

test('a destination detached after the live publication link can be reauthorized without rerendering', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-detached-link-'));
	const output = join(root, 'outputs');
	const detachedOutput = join(root, 'detached');
	const staging = join(root, 'private');
	const databasePath = join(root, 'delivery.sqlite');
	context.after(() => rm(root, { force: true, recursive: true }));
	await mkdir(output);
	const service = await SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(staging), readProjectIdentity: () => PROJECT,
		beforeFileFence(operation) { if (operation === 'publication-link') renameSync(output, detachedOutput); },
	});
	try {
		const { grantId } = await service.authorizeRoot(output);
		const request = deliveryDescription(grantId);
		const current = authority(request);
		const { jobId } = await service.enqueue(request, null, admission(request));
		const claim = await service.claimNext(current, jobId);
		assert.ok(claim);
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const fileName = 'linked.wav';
		const expected = result(request, bytes.byteLength, undefined, fileName);
		const { writeId } = await service.beginWrite({ claimId: claim.claimId, fileName, size: bytes.byteLength });
		await service.writeChunk({ writeId, offset: 0, bytes });
		await service.finishWrite(writeId);
		await assert.rejects(service.complete({ claimId: claim.claimId, report: expected.report,
			currentAuthority: current, revalidateAuthority: () => current }));
		const detachedFile = join(detachedOutput, fileName);
		const identity = (await stat(detachedFile, { bigint: true })).ino;
		assert.deepEqual(new Uint8Array(await readFile(detachedFile)), bytes);
		const blocked = service.list().entries[0];
		assert.equal(blocked?.state, 'needs-authorization');
		assert.equal(blocked.lastFailureCode, 'authorization-required');
		assert.deepEqual(blocked.reportHistory, []);
		using database = new DatabaseSync(databasePath);
		const journal = database.prepare('SELECT phase FROM delivery_publication_journal WHERE job_id = ?');
		assert.equal(journal.get(jobId)?.phase, 'prepared');
		assert.equal((await readdir(staging)).length, 1);
		await rename(detachedOutput, output);
		assert.deepEqual(await service.reauthorizeRoot(grantId, output), { grantId });
		const completed = service.list().entries[0];
		assert.equal(completed?.state, 'completed');
		assert.equal(completed.attempt, 1);
		assert.deepEqual(completed.result, expected);
		assert.deepEqual(completed.reportHistory, [{ attempt: 1, outcome: 'completed', failureCode: null, report: expected.report }]);
		assert.equal(journal.get(jobId), undefined);
		assert.deepEqual(await readdir(staging), []);
		const final = join(output, fileName);
		assert.equal((await stat(final, { bigint: true })).ino, identity);
		assert.deepEqual(new Uint8Array(await readFile(final)), bytes);
	} finally { await service.close(); }
});

test('desktop startup preserves an authenticated final through receipt disagreement and destination loss', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-recovery-receipt-'));
	const output = join(root, 'outputs');
	const detachedOutput = join(root, 'detached-outputs');
	const staging = join(root, 'private');
	const databasePath = join(root, 'delivery.sqlite');
	const session: { active?: SoundscaperDeliveryService; recovered?: SoundscaperDeliveryService } = {};
	try {
		await mkdir(output);
		let now = 1_000;
		type RecoveryPhase = 'final-inspection' | 'durability-sync' | 'stage-cleanup';
		let detachDuring: RecoveryPhase | null = null;
		let inspectionUnavailable = false;
		let cleanupUnavailable: 'before' | 'after' | null = null;
		const detachOutput = async (phase: RecoveryPhase) => {
			if (detachDuring !== phase) return;
			detachDuring = null;
			await rename(output, detachedOutput);
		};
		const filesystem = createSoundscaperDeliveryFilesystemFixture(staging);
		const start = (beforeFileFence?: (operation: string) => void) => SoundscaperDeliveryService.start({
			databasePath, now: () => now,
			filesystem: {
				...filesystem,
				async inspectFinal(...args) {
					if (inspectionUnavailable) throw new Error('Temporary final inspection failure');
					await detachOutput('final-inspection');
					const inspected = await filesystem.inspectFinal(...args);
					if (detachDuring === 'durability-sync') assert.ok(inspected);
					await detachOutput('durability-sync');
					return inspected;
				},
				async removeRecovered(...args) {
					await detachOutput('stage-cleanup');
					await stat(args[0].rootPath);
					if (cleanupUnavailable === 'before') throw new Error('Temporary staging cleanup failure');
					const removed = await filesystem.removeRecovered(...args);
					if (cleanupUnavailable === 'after') throw new Error('Temporary staging cleanup acknowledgement failure');
					return removed;
				},
			},
			readProjectIdentity: () => request.projectIdentity,
			...(beforeFileFence === undefined ? {} : { beforeFileFence }),
		});
		let replacement: SoundscaperDeliveryWriterLease | undefined;
		const first = await start(operation => {
			if (operation !== 'publication-link' || replacement !== undefined) return;
			now = 31_001;
			replacement = acquireSoundscaperDeliveryWriterLease(database, {
				leaseId: 'replacement-lease', instanceId: 'replacement-instance', processId: 99, nowMs: now,
			});
		});
		session.active = first;
		using database = new DatabaseSync(databasePath);
		const grant = await first.authorizeRoot(output);
		const request = deliveryDescription(grant.grantId);
		const queued = await first.enqueue(request, null, admission(request));
		const current = authority(request);
		const claim = await first.claimNext(current, queued.jobId);
		assert.ok(claim);
		const independentRequest = deliveryDescription(grant.grantId, 96_000);
		const independent = await first.enqueue(independentRequest, null, admission(independentRequest));
		const audio = Uint8Array.of(1, 2, 3, 4);
		const fileName = 'linked.wav';
		const file = join(output, fileName);
		const sha256 = createHash('sha256').update(audio).digest('hex');
		const expected = result(request, audio.byteLength, sha256, fileName);
		const { writeId } = await first.beginWrite({ claimId: claim.claimId, fileName, size: audio.byteLength });
		await first.writeChunk({ writeId, offset: 0, bytes: audio });
		await first.finishWrite(writeId);
		await assert.rejects(first.complete({ claimId: claim.claimId, report: expected.report,
			currentAuthority: current, revalidateAuthority: () => current }), /fenced|taken over/u);
		assert.ok(replacement);
		await first.close();
		assert.equal(releaseSoundscaperDeliveryWriterLease(database, replacement), true);
		const selectJournal = database.prepare('SELECT * FROM delivery_publication_journal WHERE job_id = ?');
		const selectQueue = database.prepare('SELECT state, claim_id, result_json FROM delivery_queue WHERE job_id = ?');
		const exactJournal = selectJournal.get(queued.jobId);
		const exactQueue = selectQueue.get(queued.jobId);
		assert.equal(exactJournal?.phase, 'prepared');
		assert.deepEqual({ ...exactQueue }, { state: 'running', claim_id: claim.claimId, result_json: null });
		const exactText = String(exactJournal?.result_json);
		assert.deepEqual(JSON.parse(exactText), expected);
		const staged = await readdir(staging);
		assert.equal(staged.length, 1);
		const identity = await stat(file, { bigint: true });
		assert.equal((await stat(join(staging, staged[0]!), { bigint: true })).ino, identity.ino);
		const update = database.prepare('UPDATE delivery_publication_journal SET result_json = ? WHERE job_id = ?');
		for (const changed of [{ fileName: 'otherx.wav' }, { byteLength: 5 }, { sha256: 'f'.repeat(64) }]) {
			const divergent = { ...expected, publication: { ...expected.publication, ...changed } };
			assert.deepEqual(validateSoundscaperDeliveryResultV1(divergent, request), divergent);
			const text = JSON.stringify(divergent);
			assert.equal(Buffer.byteLength(text), Buffer.byteLength(exactText));
			update.run(text, queued.jobId);
			const retainedJournal = selectJournal.get(queued.jobId);
			await assert.rejects(async () => { session.recovered = await start(); }, /publication receipt.*journal/u);
			assert.deepEqual(selectJournal.get(queued.jobId), retainedJournal);
			assert.deepEqual(selectQueue.get(queued.jobId), exactQueue);
			assert.deepEqual(await readdir(staging), staged);
			assert.deepEqual(await readdir(output), [fileName]);
			assert.equal((await stat(file, { bigint: true })).ino, identity.ino);
			assert.deepEqual(new Uint8Array(await readFile(file)), audio);
		}
		update.run(exactText, queued.jobId);
		const barrierError = new Error('The active delivery root could not sync.');
		const blockedForSync = await start(operation => {
			if (operation === 'directory-sync') throw barrierError;
		});
		session.recovered = blockedForSync;
		const pendingSync = blockedForSync.list().entries[0];
		assert.equal(pendingSync?.state, 'needs-authorization');
		assert.equal(pendingSync.lastFailureCode, 'publication-sync-unavailable');
		assert.deepEqual(pendingSync.reportHistory, []);
		assert.deepEqual(selectJournal.get(queued.jobId), exactJournal);
		assert.deepEqual(await readdir(staging), staged);
		assert.equal((await stat(file, { bigint: true })).ino, identity.ino);
		assert.deepEqual(new Uint8Array(await readFile(file)), audio);
		const independentClaim = await blockedForSync.claimNext(authority(independentRequest), independent.jobId);
		assert.ok(independentClaim);
		await blockedForSync.releaseClaim(independentClaim.claimId);
		await blockedForSync.close();
		for (const phase of ['final-inspection', 'durability-sync', 'stage-cleanup'] as const) {
			detachDuring = phase;
			const unavailable = await start();
			try {
				const blocked = unavailable.list().entries[0];
				assert.equal(blocked?.state, 'needs-authorization', phase);
				assert.equal(blocked?.lastFailureCode, 'authorization-required');
				assert.deepEqual(blocked?.reportHistory, []);
				assert.deepEqual({ ...selectJournal.get(queued.jobId) }, {
					...exactJournal, phase: phase === 'stage-cleanup' ? 'published' : 'prepared',
				});
				assert.deepEqual(await readdir(staging), staged);
				const detachedFile = join(detachedOutput, fileName);
				assert.equal((await stat(detachedFile, { bigint: true })).ino, identity.ino);
				assert.deepEqual(new Uint8Array(await readFile(detachedFile)), audio);
			} finally {
				await unavailable.close();
				await rename(detachedOutput, output);
			}
		}
		const retained = selectJournal.get(queued.jobId);
		inspectionUnavailable = true;
		const recovered = await start();
		session.recovered = recovered;
		const pending = recovered.list({ currentProjectIdentity: current.projectIdentity }).entries;
		assert.equal(pending.find(({ jobId }) => jobId === queued.jobId)?.state, 'needs-authorization');
		assert.equal(pending.find(({ jobId }) => jobId === queued.jobId)?.lastFailureCode, 'publication-inspection-unavailable');
		assert.equal(pending.find(({ jobId }) => jobId === independent.jobId)?.state, 'queued');
		assert.deepEqual(selectJournal.get(queued.jobId), retained);
		assert.deepEqual(await readdir(staging), staged);
		assert.equal((await stat(file, { bigint: true })).ino, identity.ino);
		assert.deepEqual(new Uint8Array(await readFile(file)), audio);
		inspectionUnavailable = false;
		for (const phase of ['before', 'after'] as const) {
			cleanupUnavailable = phase;
			await recovered.reauthorizeRoot(grant.grantId, output);
			const pendingCleanup = recovered.list().entries[0];
			assert.equal(pendingCleanup?.state, 'needs-authorization', phase);
			assert.equal(pendingCleanup?.lastFailureCode, 'publication-cleanup-unavailable');
			assert.deepEqual(pendingCleanup?.reportHistory, []);
			assert.deepEqual(selectJournal.get(queued.jobId), retained);
			assert.deepEqual(await readdir(staging), phase === 'before' ? staged : []);
			assert.equal((await stat(file, { bigint: true })).ino, identity.ino);
			assert.deepEqual(new Uint8Array(await readFile(file)), audio);
		}
		cleanupUnavailable = null;
		await recovered.reauthorizeRoot(grant.grantId, output);
		const completed = recovered.list().entries[0];
		assert.equal(completed?.state, 'completed');
		assert.deepEqual(completed?.result, expected);
		assert.deepEqual(completed?.reportHistory, [{ attempt: 1, outcome: 'completed', failureCode: null, report: expected.report }]);
		assert.equal(selectJournal.get(queued.jobId), undefined);
		assert.deepEqual(await readdir(staging), []);
		assert.equal((await stat(file, { bigint: true })).ino, identity.ino);
		assert.deepEqual(new Uint8Array(await readFile(file)), audio);
	} finally {
		try { await session.recovered?.close(); }
		finally {
			try { await session.active?.close(); } finally { await rm(root, { force: true, recursive: true }); }
		}
	}
});

test('reauthorizing the same directory settles an already linked delivery without rerendering it', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-live-recovery-'));
	context.after(() => rm(root, { force: true, recursive: true }));
	const output = join(root, 'outputs');
	const detachedOutput = join(root, 'detached-outputs');
	const staging = join(root, 'private');
	const databasePath = join(root, 'delivery.sqlite');
	await mkdir(output);
	let now = 1_000;
	let replacement: SoundscaperDeliveryWriterLease | undefined;
	const filesystem = createSoundscaperDeliveryFilesystemFixture(staging);
	const createInspectionGate = () => ({ entered: deferred<void>(), release: deferred<void>() });
	let inspectionGate: ReturnType<typeof createInspectionGate> | undefined;
	const start = (beforeFileFence?: (operation: string) => void) => SoundscaperDeliveryService.start({
		databasePath, now: () => now, readProjectIdentity: () => PROJECT,
		filesystem: {
			...filesystem,
			async inspectFinal(...args) {
				const gate = inspectionGate;
				if (gate) { gate.entered.resolve(); await gate.release.promise; }
				return filesystem.inspectFinal(...args);
			},
		},
		...(beforeFileFence === undefined ? {} : { beforeFileFence }),
	});
	using database = new DatabaseSync(databasePath);
	let service = await start(operation => {
		if (operation !== 'publication-link' || replacement !== undefined) return;
		now = 31_001;
		replacement = acquireSoundscaperDeliveryWriterLease(database, {
			leaseId: 'live-recovery-replacement', instanceId: 'live-recovery-instance', processId: 99, nowMs: now,
		});
	});
	try {
		const { grantId } = await service.authorizeRoot(output);
		const request = deliveryDescription(grantId);
		const queued = await service.enqueue(request, null, admission(request));
		const current = authority(request);
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const fileName = 'linked.wav';
		const expectedResult = result(request, bytes.byteLength, undefined, fileName);
		const expected = {
			...expectedResult,
			report: {
				...expectedResult.report,
				items: createFixtureArray(192, (clip) => ({
					code: 'rendered-source', severity: 'info' as const, disposition: 'preserved' as const,
					scope: { clip }, data: { details: 'Recorded output from the exact authored source.' },
				})),
				counts: { preserved: 192, missing: 0, converted: 0, omitted: 0 },
			},
		};
		const previousReport = {
			...expected.report,
			items: expected.report.items.map(item => ({ ...item, code: 'first-attempt-source' })),
		};
		const first = await service.claimNext(current, queued.jobId);
		assert.ok(first);
		await service.fail(first.claimId, 'encode-failed', previousReport);
		service.retry(queued.jobId);
		const claim = await service.claimNext(current, queued.jobId);
		assert.ok(claim);
		const { writeId } = await service.beginWrite({ claimId: claim.claimId, fileName, size: bytes.byteLength });
		await service.writeChunk({ writeId, offset: 0, bytes });
		await service.finishWrite(writeId);
		await assert.rejects(service.complete({ claimId: claim.claimId, report: expected.report,
			currentAuthority: current, revalidateAuthority: () => current }), /fenced|taken over/u);
		assert.ok(replacement);
		await service.close();
		assert.equal(releaseSoundscaperDeliveryWriterLease(database, replacement), true);
		const journal = database.prepare('SELECT phase FROM delivery_publication_journal WHERE job_id = ?');
		assert.equal(journal.get(queued.jobId)?.phase, 'prepared');
		const file = join(output, fileName);
		const inode = (await stat(file, { bigint: true })).ino;
		assert.deepEqual(new Uint8Array(await readFile(file)), bytes);

		await rename(output, detachedOutput);
		const bytesRead = { receipt: 0, description: 0 };
		const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
		const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
		const recordReceipt = (row: Record<string, unknown> | undefined) => {
			if (typeof row?.result_json === 'string') bytesRead.receipt += Buffer.byteLength(row.result_json);
		};
		const scan = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
			const rows = all.call(this, ...args);
			if (this.sourceSQL.includes('FROM delivery_publication_journal')) rows.forEach(recordReceipt);
			return rows;
		});
		const lookup = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
			const row = get.call(this, ...args);
			if (this.sourceSQL.includes('FROM delivery_publication_journal')) recordReceipt(row);
			if (row?.job_id === queued.jobId && typeof row.description_json === 'string') {
				bytesRead.description += Buffer.byteLength(row.description_json);
			}
			return row;
		});
		try { service = await start(); } finally { lookup.mock.restore(); scan.mock.restore(); }
		assert.equal(service.list().entries[0]?.state, 'needs-authorization');
		assert.equal(journal.get(queued.jobId)?.phase, 'prepared');
		context.diagnostic(`Publication payload bytes read with an unavailable destination: ${JSON.stringify(bytesRead)}`);
		assert.deepEqual(bytesRead, { receipt: 0, description: 0 });
		await rename(detachedOutput, output);
		const privateFiles = await readdir(staging);

		const revokedInspection = createInspectionGate();
		inspectionGate = revokedInspection;
		const revokedAuthorization = service.reauthorizeRoot(grantId, output);
		try {
			await Promise.race([revokedInspection.entered.promise, revokedAuthorization]);
			assert.equal(await service.revokeRoot(grantId), true);
		} finally { revokedInspection.release.resolve(); }
		assert.deepEqual(await revokedAuthorization, { grantId });
		assert.equal(service.list().entries[0]?.state, 'needs-authorization');
		assert.equal(journal.get(queued.jobId)?.phase, 'prepared');
		assert.deepEqual(await readdir(staging), privateFiles);

		const settledInspection = createInspectionGate();
		inspectionGate = settledInspection;
		let priorReportBytes = 0;
		const priorReportLookup = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
			const row = get.call(this, ...args);
			if (row?.job_id === queued.jobId && typeof row.report_json === 'string') priorReportBytes += Buffer.byteLength(row.report_json);
			return row;
		});
		const authorization = service.reauthorizeRoot(grantId, output);
		let cancellation: Promise<void> | undefined;
		try {
			await Promise.race([settledInspection.entered.promise, authorization]);
			let retired = false;
			cancellation = service.cancel(queued.jobId).then(() => { retired = true; });
			await settle();
			assert.equal(retired, false);
		} finally { settledInspection.release.resolve(); }
		assert.deepEqual(await authorization.finally(() => priorReportLookup.mock.restore()), { grantId });
		await cancellation;

		const completed = service.list({ currentProjectIdentity: current.projectIdentity }).entries[0];
		assert.equal(completed?.state, 'completed');
		assert.equal(completed?.attempt, 2);
		assert.deepEqual(completed?.result, expected);
		assert.deepEqual(completed?.reportHistory, [
			{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report: previousReport },
			{ attempt: 2, outcome: 'completed', failureCode: null, report: expected.report },
		]);
		assert.equal(journal.get(queued.jobId), undefined);
		assert.equal(await service.claimNext(current, queued.jobId), null);
		assert.deepEqual(await readdir(staging), []);
		assert.deepEqual(new Uint8Array(await readFile(file)), bytes);
		assert.equal((await stat(file, { bigint: true })).ino, inode);
		assert.equal(priorReportBytes, 0, 'verifying a linked publication does not need the previous attempt report');
	} finally { await service.close(); }
});
