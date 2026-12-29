/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc } from '../desktop/soundscaper-delivery-main-ipc.ts';
import type { SoundscaperDeliverySummary } from '../desktop/soundscaper-delivery-service-contract.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import {
	createSoundscaperDeliveryDescriptionV1,
} from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { deferred } from './helpers/async-test-control.ts';
import { description, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('completing a retry loads prior reports only for the settled summary', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-retry-publication-'));
	const service = await SoundscaperDeliveryService.start({
		databasePath: join(root, 'delivery.sqlite'),
		filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private')),
		readProjectIdentity: () => description().projectIdentity,
	});
	context.after(async () => {
		try { await service.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const { grantId } = await service.authorizeRoot(root);
	const request = queuedDescription(grantId, 'Retried master');
	const { jobId } = await service.enqueue(request, null, admission(request));
	const current = authority(request);
	const first = await service.claimNext(current, jobId);
	assert.ok(first);
	const failedReport: DeliveryReport = {
		...result(request).report,
		items: createFixtureArray(192, (clip) => ({
			code: 'source-inspection-failed', severity: 'error', disposition: 'missing',
			scope: { clip }, data: { details: 'The source was unavailable during the first delivery attempt.' },
		})),
		counts: { missing: 192, converted: 0, preserved: 0, omitted: 0 },
	};
	await service.fail(first.claimId, 'encode-failed', failedReport);
	service.retry(jobId);
	const second = await service.claimNext(current, jobId);
	assert.ok(second);
	const bytes = Uint8Array.of(1, 2, 3, 4);
	const fileName = 'retried.wav';
	const { writeId } = await service.beginWrite({ claimId: second.claimId, fileName, size: bytes.byteLength });
	await service.writeChunk({ writeId, offset: 0, bytes });
	await service.finishWrite(writeId);
	const expected = {
		...result(request, bytes.byteLength, undefined, fileName),
		report: {
			...failedReport,
			items: failedReport.items.map(({ scope }) => ({
				code: 'retried-source-delivered', severity: 'info' as const, disposition: 'preserved' as const,
				scope, data: { details: 'The exact source was restored for the completed retry.' },
			})),
			counts: { missing: 0, converted: 0, preserved: 192, omitted: 0 },
		},
	};
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	let claimReads = 0;
	let previousReportBytes = 0;
	let parsedReceiptBytes = 0;
	let completionWrites = 0;
	let preparedResult: SQLInputValue | undefined;
	let completedResult: SQLInputValue | undefined;
	let preparedAt = 0;
	let completedAt = 0;
	const serializations = context.mock.method(JSON, 'stringify');
	const run: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['run']> = StatementSync.prototype.run;
	const writing = context.mock.method(StatementSync.prototype, 'run', function (this: StatementSync, ...args: SQLInputValue[]) {
		const changed = run.call(this, ...args);
		if (this.sourceSQL.includes('INSERT INTO delivery_publication_journal') && args[0] === jobId) {
			preparedResult = args[5];
			preparedAt = serializations.mock.callCount();
		}
		if (this.sourceSQL.includes("UPDATE delivery_queue SET state = 'completed'") && args.at(-1) === jobId) {
			completedResult = args[0];
			completedAt = serializations.mock.callCount();
			completionWrites++;
		}
		return changed;
	});
	const parse = JSON.parse;
	const parsing = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (completionWrites && value.includes('"retried-source-delivered"')) parsedReceiptBytes += Buffer.byteLength(value);
		return parse(value, reviver) as unknown;
	});
	const observation = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (this.sourceSQL.includes("claim_id = ? AND state = 'running'") && args[0] === second.claimId) {
			claimReads++;
			if (typeof row?.report_json === 'string') previousReportBytes += Buffer.byteLength(row.report_json);
		}
		return row;
	});
	const completed = await service.complete({ claimId: second.claimId, report: expected.report,
		currentAuthority: current, revalidateAuthority: () => current }).finally(() => {
		observation.mock.restore();
		parsing.mock.restore();
		writing.mock.restore();
		serializations.mock.restore();
	});
	assert.deepEqual(completed.result, expected);
	assert.deepEqual(completed.reportHistory, [
		{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report: failedReport },
		{ attempt: 2, outcome: 'completed', failureCode: null, report: expected.report },
	]);
	assert.deepEqual([...await readFile(join(root, fileName))], [...bytes]);
	assert.equal(claimReads, 1);
	assert.equal(completionWrites, 1);
	assert.equal(previousReportBytes, 0, 'publication admission must read only fields needed for the active attempt');
	assert.equal(parsedReceiptBytes, 0, 'the completed summary can reuse the receipt validated during publication');
	assert.equal(typeof preparedResult, 'string');
	assert.equal(completedResult, preparedResult);
	const repeatedResultBytes = serializations.mock.calls.slice(preparedAt, completedAt)
		.filter(({ result }) => result === preparedResult).reduce((total, { result }) => total + Buffer.byteLength(String(result)), 0);
	assert.equal(repeatedResultBytes, 0, 'committing the result can reuse the bytes prepared in the journal');
});

test('batch enqueue reuses destination and insert results for its fresh summaries', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-enqueue-summary-'));
	const service = await SoundscaperDeliveryService.start({
		databasePath: join(root, 'delivery.sqlite'),
		filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private')),
		readProjectIdentity: () => description().projectIdentity,
	});
	context.after(async () => {
		try { await service.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const grant = await service.authorizeRoot(root);
	const descriptions = ['One', 'Two', 'Three'].map((name) => queuedDescription(grant.grantId, name));
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	const summaries = await service.enqueueBatch({
		items: descriptions.map((description) => ({ description, batch: null })),
		admission: { ...admission(descriptions[0]!), planFingerprints: descriptions.map(({ planFingerprint }) => planFingerprint) },
	});
	const queries = prepare.mock.calls.map(({ arguments: [sql] }) => String(sql));
	prepare.mock.restore();
	assert.deepEqual(summaries.map(({ label, reportHistory }) => [label, reportHistory]), [
		['One', []], ['Two', []], ['Three', []],
	]);
	assert.equal(queries.filter((sql) => sql.includes('SELECT * FROM delivery_roots')).length, 1);
	assert.equal(queries.filter((sql) => sql.includes('SELECT * FROM delivery_queue WHERE job_id')).length, 0);
	assert.equal(queries.filter((sql) => sql.includes('FROM delivery_attempt_reports')).length, 0);
});

test('persistent audio batch admission reuses the admitted plan and preserves its member before saving', { timeout: 10_000 }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-enqueue-plan-'));
	const databasePath = join(root, 'delivery.sqlite');
	const projectIdentity = description().projectIdentity;
	const checkingProject = deferred<void>();
	const releaseProject = deferred<void>();
	let holdProject = false;
	const service = await SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private')),
		readProjectIdentity: async () => {
			if (holdProject) { checkingProject.resolve(); await releaseProject.promise; }
			return projectIdentity;
		},
	}).catch(async (error: unknown) => { await rm(root, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await service.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const { grantId } = await service.authorizeRoot(root);
	const items = createFixtureArray(24, (index) => {
		const batchId = 'album-masters';
		const memberId = `track-${String(index)}`;
		const presetId = 'wave-master';
		const label = `Track ${String(index + 1)}`;
		const target = { kind: 'project' } as const;
		const mode = 'mix' as const;
		const settings = { format: 'wav', programmeNotes: `${memberId} checked ${'x'.repeat(32 * 1_024)}` };
		return {
			description: createSoundscaperDeliveryDescriptionV1({ label, projectIdentity, destinationGrantId: grantId,
				plan: createSoundscaperPersistentAudioDeliveryPlanV1({
					settings, batch: { batchId, memberId, presetId, target, mode },
					exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
				}),
			}),
			batch: { batchId, member: { memberId, presetId, label, target, mode, settings } },
		};
	});
	const first = items[0]!;
	const expected = items.map(({ batch }) => structuredClone(batch));
	const admission = { projectIdentity, planFingerprints: items.map(item => item.description.planFingerprint),
		saved: true as const, clean: true as const, named: true as const };
	await assert.rejects(service.enqueueBatch({ items: [{ ...first, batch: { ...first.batch, batchId: 'other' } }, ...items.slice(1)], admission }),
		/batch authority must be sealed/u);
	const changedPlan = first.description.planPayload.replace('checked', 'ignored');
	await assert.rejects(service.enqueueBatch({
		items: [{ ...first, description: { ...first.description, planPayload: changedPlan } }, ...items.slice(1)], admission,
	}), /plan payload and fingerprint disagree/u);
	assert.deepEqual(service.list().entries, []);

	const plans = new Set(items.map(item => item.description.planPayload));
	const descriptions = new Set(items.map(({ description }) => JSON.stringify(description)));
	const parse = JSON.parse;
	let planParses = 0;
	let descriptionParses = 0;
	let returnedBytes = 0;
	const observe = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (plans.has(value)) planParses++;
		if (descriptions.has(value)) descriptionParses++;
		return parse(value, reviver);
	});
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const observeInsert = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (this.sourceSQL.trimStart().startsWith('INSERT INTO delivery_queue (')) {
			for (const value of [row?.description_json, row?.batch_member_json]) {
				if (typeof value === 'string') returnedBytes += Buffer.byteLength(value);
			}
		}
		return row;
	});
	holdProject = true;
	const enqueued = service.enqueueBatch({ items, admission });
	try {
		await Promise.race([checkingProject.promise, enqueued]);
		first.batch.batchId = 'changed-after-admission';
		first.batch.member.settings.programmeNotes = 'changed after admission';
	} finally { releaseProject.resolve(); }
	const summaries = await enqueued.finally(() => { observe.mock.restore(); observeInsert.mock.restore(); });
	assert.deepEqual({ descriptionParses, planParses }, { descriptionParses: 0, planParses: 4 * items.length });
	context.diagnostic(`Persisted plan and batch bytes returned with new queue rows: ${String(returnedBytes)}`);
	assert.equal(returnedBytes, 0);
	const summaryBytes = [...descriptions, ...plans].reduce((size, text) => size + Buffer.byteLength(text), 0);
	context.diagnostic(`Enqueue summaries reuse admitted descriptions and plans covering ${String(summaryBytes)} JSON bytes`);
	assert.deepEqual(summaries.map(({ batchId, batchMember }) => ({ batchId, member: batchMember })), expected);
	const list = () => service.list({ currentProjectIdentity: projectIdentity }).entries;
	const queued = summaries.map(summary => ({ ...summary, state: 'queued' }));
	assert.deepEqual(list(), queued);

	using database = new DatabaseSync(databasePath);
	const texts = new Set(database.prepare('SELECT batch_member_json AS text FROM delivery_queue').all()
		.map(({ text }) => text));
	assert.equal(texts.size, items.length);
	let memberParses = 0;
	let parsedBytes = 0;
	const memberObserver = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (texts.has(value)) { memberParses++; parsedBytes += Buffer.byteLength(value); }
		return parse(value, reviver);
	});
	try {
		for (let refresh = 0; refresh < 6; refresh++) assert.deepEqual(list(), queued);
	} finally { memberObserver.mock.restore(); }
	assert.equal(memberParses, 0, `warm queue refreshes reparsed ${String(parsedBytes)} batch member bytes`);

	const firstJob = summaries[0]!;
	const settings = list()[0]?.batchMember?.settings;
	assert.ok(settings && typeof settings === 'object');
	Reflect.set(settings, 'programmeNotes', 'changed by a summary caller');
	assert.deepEqual(list(), queued);
	const original = database.prepare('SELECT batch_member_json AS text FROM delivery_queue WHERE job_id = ?').get(firstJob.jobId)?.text;
	assert.ok(typeof original === 'string');
	const write = database.prepare('UPDATE delivery_queue SET batch_member_json = ? WHERE job_id = ?');
	const changed = original.replace('checked', 'updated');
	assert.notEqual(changed, original);
	assert.equal(Buffer.byteLength(changed), Buffer.byteLength(original));
	write.run(changed, firstJob.jobId);
	try {
		const member = expected[0]!.member;
		assert.deepEqual(list()[0]?.batchMember, {
			...member, settings: { ...member.settings, programmeNotes: member.settings.programmeNotes.replace('checked', 'updated') },
		});
		write.run(`!${changed.slice(1)}`, firstJob.jobId);
		assert.throws(list, SyntaxError);
	} finally { write.run(original, firstJob.jobId); }
	assert.deepEqual(list(), queued);
});

test('validated success and failure reports survive service restart independently of results', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-reports-'));
	const outputRoot = join(root, 'output');
	const privateRoot = join(root, 'private');
	const databasePath = join(root, 'delivery.sqlite');
	await mkdir(outputRoot);
	context.after(async () => { await rm(root, { recursive: true, force: true }); });
	const filesystem = createSoundscaperDeliveryFilesystemFixture(privateRoot);
	const start = () => SoundscaperDeliveryService.start({
		databasePath, filesystem,
		readProjectIdentity: async () => description().projectIdentity,
	});

	let service = await start();
	const grant = await service.authorizeRoot(outputRoot);
	const failedDescription = queuedDescription(grant.grantId, 'Failed master');
	const completedDescription = queuedDescription(grant.grantId, 'Completed master');
	const failed = await service.enqueue(failedDescription, null, admission(failedDescription));
	const completed = await service.enqueue(completedDescription, null, admission(completedDescription));
	const failedClaim = await service.claimNext(authority(failedDescription));
	const failedReport = result(failedDescription).report;
	await service.fail(failedClaim!.claimId, 'encode-failed', failedReport);
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.report, failedReport);
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.reportHistory, [{
		attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report: failedReport,
	}]);
	assert.equal(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.result, null);
	service.retry(failed.jobId);
	const retriedClaim = await service.claimNext(authority(failedDescription), failed.jobId);
	assert.ok(retriedClaim);
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.report, failedReport,
		'claiming a retry must not erase the preceding attempt report');
	const secondFailedReport = {
		...failedReport,
		items: [{ code: 'retry-failed', severity: 'error', disposition: 'missing', scope: {}, data: {} }],
		counts: { preserved: 0, converted: 0, missing: 1, omitted: 0 },
	};
	await service.fail(retriedClaim.claimId, 'retry-encode-failed', secondFailedReport);
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.reportHistory, [
		{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report: failedReport },
		{ attempt: 2, outcome: 'failed', failureCode: 'retry-encode-failed', report: secondFailedReport },
	]);
	await service.close();

	service = await start();
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.report, secondFailedReport);
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === failed.jobId)?.reportHistory, [
		{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report: failedReport },
		{ attempt: 2, outcome: 'failed', failureCode: 'retry-encode-failed', report: secondFailedReport },
	]);
	const completedClaim = await service.claimNext(authority(completedDescription), completed.jobId);
	const write = await service.beginWrite({
		claimId: completedClaim!.claimId, fileName: 'completed.wav', size: 4,
	});
	await service.writeChunk({ writeId: write.writeId, offset: 0, bytes: Uint8Array.of(1, 2, 3, 4) });
	await service.finishWrite(write.writeId);
	service.updateProgress(completedClaim!.claimId, 0.98);
	const completedReport = result(completedDescription, 4, undefined, 'completed.wav').report;
	await service.complete({
		claimId: completedClaim!.claimId,
		report: completedReport,
		currentAuthority: authority(completedDescription),
		revalidateAuthority: () => authority(completedDescription),
	});
	await service.close();

	service = await start();
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	const rows = new Map(service.list().entries.map((entry) => [entry.jobId, entry]));
	const reportQueries = prepare.mock.calls.filter(({ arguments: [sql] }) =>
		String(sql).includes('FROM delivery_attempt_reports'));
	prepare.mock.restore();
	assert.equal(reportQueries.length, 1, 'one report query covers the whole visible page');
	const firstPage = service.list({ limit: 1 });
	assert.ok(firstPage.nextCursor);
	assert.equal(firstPage.entries[0]?.reportHistory.length, 2);
	const secondPage = service.list({ limit: 1, cursor: firstPage.nextCursor });
	assert.equal(secondPage.entries[0]?.reportHistory.length, 1);
	assert.deepEqual(rows.get(failed.jobId)?.report, secondFailedReport);
	assert.deepEqual(rows.get(failed.jobId)?.reportHistory.map(({ attempt, failureCode }) => ({ attempt, failureCode })), [
		{ attempt: 1, failureCode: 'encode-failed' },
		{ attempt: 2, failureCode: 'retry-encode-failed' },
	]);
	assert.deepEqual(rows.get(completed.jobId)?.report, completedReport);
	assert.equal(rows.get(completed.jobId)?.progress, 1);
	assert.deepEqual(rows.get(completed.jobId)?.reportHistory, [{
		attempt: 1, outcome: 'completed', failureCode: null, report: completedReport,
	}]);
	assert.deepEqual(rows.get(completed.jobId)?.result?.report, completedReport);
	assert.deepEqual([...await readFile(join(outputRoot, 'completed.wav'))], [1, 2, 3, 4]);
	const conflictDescription = queuedDescription(grant.grantId, 'Conflicted master');
	const conflict = await service.enqueue(conflictDescription, null, admission(conflictDescription));
	const conflictClaim = await service.claimNext(authority(conflictDescription), conflict.jobId);
	const conflictWrite = await service.beginWrite({
		claimId: conflictClaim!.claimId, fileName: 'conflict.wav', size: 4,
	});
	await service.writeChunk({
		writeId: conflictWrite.writeId, offset: 0, bytes: Uint8Array.of(1, 2, 3, 4),
	});
	await service.finishWrite(conflictWrite.writeId);
	await writeFile(join(outputRoot, 'conflict.wav'), Uint8Array.of(9, 9, 9, 9));
	const conflictReport = result(conflictDescription, 4, undefined, 'conflict.wav').report;
	await assert.rejects(service.complete({
		claimId: conflictClaim!.claimId, report: conflictReport,
		currentAuthority: authority(conflictDescription),
		revalidateAuthority: () => authority(conflictDescription),
	}), /exists|replace|conflict/iu);
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === conflict.jobId)?.report, conflictReport);
	assert.deepEqual([...await readFile(join(outputRoot, 'conflict.wav'))], [9, 9, 9, 9]);
	await service.close();
	service = await start();
	assert.deepEqual(service.list().entries.find(({ jobId }) => jobId === conflict.jobId)?.report, conflictReport);
	await service.close();
	const evidence = new DatabaseSync(databasePath);
	assert.throws(() => evidence.prepare(`
		UPDATE delivery_attempt_reports SET failure_code = 'rewritten' WHERE job_id = ?
	`).run(failed.jobId), /append-only/iu);
	assert.throws(() => evidence.prepare(
		'DELETE FROM delivery_attempt_reports WHERE job_id = ?',
	).run(failed.jobId), /append-only/iu);
	assert.equal(Number((evidence.prepare(
		'SELECT COUNT(*) AS count FROM delivery_attempt_reports WHERE job_id = ?',
	).get(failed.jobId) as Record<string, unknown>).count), 2);
	evidence.close();
});

test('Main queue refresh reuses sealed reports while persisted text stays identical', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-report-refresh-'));
	context.after(async () => { await rm(root, { force: true, recursive: true }); });
	const databasePath = join(root, 'delivery.sqlite');
	const start = () => SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private')),
		readProjectIdentity: () => description().projectIdentity,
	});
	const publisher = await start();
	const expected = new Map<string, DeliveryReport>();
	try {
		const grant = await publisher.authorizeRoot(root);
		for (let index = 0; index < 8; index++) {
			const request = queuedDescription(grant.grantId, `Master ${String(index + 1)}`);
			const job = await publisher.enqueue(request, null, admission(request));
			const claim = await publisher.claimNext(authority(request), job.jobId);
			assert.ok(claim);
			const report: DeliveryReport = {
				...result(request).report,
				items: createFixtureArray(320, (clip) => ({
					code: 'missing-source', severity: 'error', disposition: 'missing',
					scope: { track: request.label, clip }, data: { details: 'The exact source media could not be decoded.' },
				})),
				counts: { preserved: 0, converted: 0, missing: 320, omitted: 0 },
			};
			await publisher.fail(claim.claimId, 'encode-failed', report);
			expected.set(job.jobId, report);
		}
	} finally { await publisher.close(); }
	const reader = await start();
	try {
		const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
		const owner = {};
		const registration = registerSoundscaperDeliveryMainIpc({
			handle: (channel, handler) => { handlers.set(channel, handler); },
			removeHandler: channel => { handlers.delete(channel); },
			on: () => undefined, removeListener: () => undefined,
			ownerFor: () => owner, service: reader,
			readProjectAuthority: () => ({ projectIdentity: description().projectIdentity, projectName: 'Album' }),
			dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
			windowFor: () => ({}),
		});
		try {
			const list = async () => await handlers.get(CHANNELS.list)!(owner) as { entries: readonly SoundscaperDeliverySummary[] };
			using database = new DatabaseSync(databasePath);
			const stored = database.prepare(`
				SELECT delivery_queue.report_json AS current, delivery_attempt_reports.report_json AS history
				FROM delivery_queue JOIN delivery_attempt_reports USING (job_id)
			`).all() as { current: string; history: string }[];
			assert.equal(stored.length, expected.size);
			assert.deepEqual(stored.map(row => row.current), stored.map(row => row.history));
			const exactTexts = new Set(stored.map(row => row.current));
			let parsedReportBytes = 0;
			let reportParses = 0;
			const parse = JSON.parse;
			const probe = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
				if (exactTexts.has(value)) { reportParses++; parsedReportBytes += Buffer.byteLength(value); }
				return parse(value, reviver) as unknown;
			});
			const refreshes = 4;
			try {
				for (let current = 0; current < refreshes; current++) {
					const { entries } = await list();
					assert.deepEqual(entries.map(row => row.jobId), [...expected.keys()]);
					for (const row of entries) {
						assert.deepEqual(row.report, expected.get(row.jobId));
						assert.equal(Reflect.set(row.report!.items[0]!.data, 'details', 'changed by caller'), false);
						assert.deepEqual(row.reportHistory, [{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report: expected.get(row.jobId) }]);
						assert.equal(row.result, null);
					}
				}
			} finally { probe.mock.restore(); }
			const [jobId, report] = expected.entries().next().value!;
			const selectCurrent = database.prepare('SELECT report_json FROM delivery_queue WHERE job_id = ?');
			const exact = String(selectCurrent.get(jobId)?.report_json);
			const changed = { ...report, items: report.items.map(item => ({ ...item, code: 'offline-source' })) };
			const changedText = JSON.stringify(changed);
			assert.equal(Buffer.byteLength(changedText), Buffer.byteLength(exact));
			const update = database.prepare('UPDATE delivery_queue SET report_json = ? WHERE job_id = ?');
			update.run(changedText, jobId);
			const updated = (await list()).entries[0];
			assert.deepEqual(updated?.report, changed);
			assert.deepEqual(updated?.reportHistory[0]?.report, report);
			update.run(JSON.stringify({ ...changed, counts: { ...changed.counts, missing: 321 } }), jobId);
			await assert.rejects(list, /report counts/u);
			update.run(exact, jobId);
			assert.deepEqual((await list()).entries[0]?.report, report);
			assert.deepEqual({ reportParses, parsedReportBytes }, {
				reportParses: expected.size,
				parsedReportBytes: stored.reduce((total, row) => total + Buffer.byteLength(row.current), 0),
			});
		} finally { await registration.dispose(); }
	} finally { await reader.close(); }
});

function queuedDescription(destinationGrantId: string, label: string) {
	return createSoundscaperDeliveryDescriptionV1({
		label, projectIdentity: description().projectIdentity, destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate: 48_000 },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
}

function authority(value: ReturnType<typeof queuedDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprint: value.planFingerprint,
	});
}

function admission(value: ReturnType<typeof queuedDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprints: Object.freeze([value.planFingerprint]),
		saved: true as const, clean: true as const, named: true as const,
	});
}
