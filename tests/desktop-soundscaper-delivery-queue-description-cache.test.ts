/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc } from '../desktop/soundscaper-delivery-main-ipc.ts';
import type { SoundscaperDeliverySummary } from '../desktop/soundscaper-delivery-service-contract.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryClaimFixture, deliveryDescription, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('ordinary queue refresh reuses verified plans and still reads live progress, reports, and changed descriptions', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-queue-description-'));
	context.after(async () => { await rm(root, { force: true, recursive: true }); });
	const databasePath = join(root, 'delivery.sqlite');
	const service = await SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private')),
		readProjectIdentity: () => PROJECT,
	});
	try {
		const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
		const owner = {};
		const registration = registerSoundscaperDeliveryMainIpc({
			handle: (channel, handler) => { handlers.set(channel, handler); },
			removeHandler: channel => { handlers.delete(channel); },
			on: () => undefined, removeListener: () => undefined,
			ownerFor: () => owner, service,
			readProjectAuthority: () => ({ projectIdentity: PROJECT, projectName: 'Album' }),
			dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [root] }) },
			windowFor: () => ({}),
		});
		try {
			await handlers.get(CHANNELS.projectIdentity)!(owner, { projectId: PROJECT.projectId });
			const grant = await handlers.get(CHANNELS.selectRoot)!(owner) as { grantId: string };
			const descriptions = createFixtureArray(32, (index) => createSoundscaperDeliveryDescriptionV1({
				label: `Master ${String(index + 1)}`, projectIdentity: PROJECT, destinationGrantId: grant.grantId,
				plan: createSoundscaperPersistentAudioDeliveryPlanV1({
					settings: { format: 'wav', programmeNotes: `${String(index)}-verified-${'x'.repeat(32 * 1_024)}` },
					exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
				}),
			}));
			const enqueued = await service.enqueueBatch({
				items: descriptions.map(description => ({ description, batch: null })),
				admission: { projectIdentity: PROJECT, planFingerprints: descriptions.map(({ planFingerprint }) => planFingerprint), saved: true, clean: true, named: true },
			});
			const first = descriptions[0]!;
			const claim = await service.claimNext({ projectIdentity: PROJECT, planFingerprint: first.planFingerprint }, enqueued[0]!.jobId);
			assert.ok(claim);
			const list = async () => await handlers.get(CHANNELS.list)!(owner, { currentProjectIdentity: PROJECT }) as { entries: readonly SoundscaperDeliverySummary[] };
			const initial = await list();
			assert.deepEqual(initial.entries.map(({ jobId }) => jobId), enqueued.map(({ jobId }) => jobId));
			const emptyHistories = new Set([...enqueued, ...initial.entries].map(({ reportHistory }) => reportHistory));
			const plans = new Set(descriptions.map(({ planPayload }) => planPayload));
			let repeatedPlanParses = 0;
			const parse = JSON.parse;
			const observation = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
				if (plans.has(value)) repeatedPlanParses++;
				return parse(value, reviver) as unknown;
			});
			try {
				for (const progress of [0.125, 0.25, 0.375, 0.5, 0.75, 0.875]) {
					service.updateProgress(claim.claimId, progress);
					const refreshed = await list();
					assert.deepEqual(refreshed.entries[0], { ...initial.entries[0], progress });
					assert.deepEqual(refreshed.entries.slice(1), initial.entries.slice(1));
					for (const { reportHistory } of refreshed.entries) emptyHistories.add(reportHistory);
				}
			} finally { observation.mock.restore(); }
			assert.equal(emptyHistories.size, 1, 'jobs with no reports share one immutable history across refreshed pages');
			const [emptyHistory] = emptyHistories;
			assert.ok(emptyHistory && Object.isFrozen(emptyHistory));
			assert.deepEqual(emptyHistory, []);
			const report = result(first).report;
			await service.fail(claim.claimId, 'encode-failed', report);
			const failed = await list();
			assert.deepEqual(failed.entries[0]?.reportHistory, [{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report }]);
			assert.ok(failed.entries.slice(1).every(({ reportHistory }) => reportHistory === emptyHistory));

			using database = new DatabaseSync(databasePath);
			const update = database.prepare('UPDATE delivery_queue SET description_json = ? WHERE job_id = ?');
			const serialized = JSON.stringify(first);
			const changedPayload = first.planPayload.replace('-verified-', '-modified-');
			const corrupt = JSON.stringify({ ...first, planPayload: changedPayload });
			assert.equal(Buffer.byteLength(corrupt), Buffer.byteLength(serialized));
			update.run(corrupt, claim.jobId);
			await assert.rejects(list, /plan payload and fingerprint disagree/u);
			const planFingerprint = createHash('sha256').update(changedPayload).digest('hex');
			update.run(JSON.stringify({ ...first, planPayload: changedPayload, planFingerprint }), claim.jobId);
			assert.equal((await list()).entries[0]?.planFingerprint, planFingerprint);
			update.run(serialized, claim.jobId);
			assert.equal((await list()).entries[0]?.planFingerprint, first.planFingerprint);
			assert.equal(repeatedPlanParses, 0, 'unchanged queue entries do not reparse or rehash their owned plan');
		} finally { await registration.dispose(); }
	} finally { await service.close(); }
});

test('native claims reuse exact persisted descriptions without a queue refresh', async context => {
	const { service, jobs, claim, outputRoot } = await deliveryClaimFixture(context, 0);
	const [jobId] = jobs;
	assert.ok(jobId);
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
	const stored = database.prepare('SELECT description_json FROM delivery_queue WHERE job_id = ?').get(jobId);
	const text = stored?.description_json;
	assert.ok(typeof text === 'string');
	const description = JSON.parse(text) as { planFingerprint: string; planPayload: string };
	const expectedPlan: unknown = JSON.parse(description.planPayload);
	const parse = JSON.parse;
	let descriptionParses = 0;
	let planParses = 0;
	const observed = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === text) descriptionParses++;
		if (value === description.planPayload) planParses++;
		return parse(value, reviver);
	});
	try {
		for (let attempt = 0; attempt < 6; attempt++) {
			const admitted = await claim(jobId);
			assert.ok(admitted);
			assert.equal(admitted.jobId, jobId);
			assert.deepEqual(admitted.description, description);
			assert.deepEqual(admitted.plan, expectedPlan);
			assert.ok(Object.isFrozen(admitted.plan));
			await service.releaseClaim(admitted.claimId);
		}
	} finally { observed.mock.restore(); }
	assert.equal(descriptionParses, 1, 'only the first claim validates the same persisted description');
	assert.equal(planParses, 9, 'the reusable frozen plan is materialized once across six claims');

	const update = database.prepare('UPDATE delivery_queue SET description_json = ? WHERE job_id = ?');
	const digest = description.planFingerprint;
	const differentDigest = (digest.startsWith('a') ? 'b' : 'a') + digest.slice(1);
	const changed = text.replace(digest, differentDigest);
	assert.notEqual(changed, text);
	update.run(changed, jobId);
	await assert.rejects(() => claim(jobId), /plan payload and fingerprint disagree/u);
	update.run(text, jobId);
	const restored = await claim(jobId);
	assert.ok(restored);
	assert.deepEqual(restored.description, description);
	await service.releaseClaim(restored.claimId);
});

test('native queue pagination does not transfer plan JSON for the next page', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Follow-up master', projectIdentity: PROJECT, destinationGrantId: fixture.grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: 'a'.repeat(32 * 1_024) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const extra = await fixture.service.enqueue(description, null, admission(description));
	let extraPlanBytes = 0;
	const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
	const observe = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		const rows = all.call(this, ...args);
		for (const row of rows) {
			if (row.job_id === extra.jobId && typeof row.description_json === 'string') {
				extraPlanBytes += Buffer.byteLength(row.description_json);
			}
		}
		return rows;
	});
	try {
		const list = () => fixture.service.list({ limit: 2, currentProjectIdentity: PROJECT });
		const initial = list();
		assert.deepEqual(initial.entries.map(({ jobId }) => jobId), [...fixture.jobs]);
		assert.ok(initial.nextCursor === '1');
		assert.deepEqual(list(), initial);
		assert.equal(extraPlanBytes, 0, 'only a scalar from the next row is needed to continue paging');
		const next = fixture.service.list({ cursor: initial.nextCursor, limit: 2, currentProjectIdentity: PROJECT });
		assert.deepEqual(next.entries, [{ ...extra, state: 'queued' }]);
		assert.equal(next.nextCursor, null);
		assert.ok(extraPlanBytes > 32 * 1_024);
		assert.deepEqual(fixture.service.list({ cursor: '2', limit: 2 }), { entries: [], paused: false, nextCursor: null });
	} finally { observe.mock.restore(); }
});

test('a queue-wide claim does not load plans after the first eligible delivery', async context => {
	const { service, jobs, grantId } = await deliveryClaimFixture(context, 0);
	const current = authority(deliveryDescription(grantId));
	const deferred = createSoundscaperDeliveryDescriptionV1({
		label: 'Later master', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const pending = await service.enqueueBatch({
		items: createFixtureArray(10, () => ({ description: deferred, batch: null })),
		admission: {
			...admission(deferred), planFingerprints: createFixtureArray(10, () => deferred.planFingerprint),
		},
	});
	const pendingIds = new Set(pending.map(({ jobId }) => jobId));
	let pendingPlanBytes = 0;
	const observe = (row: Record<string, unknown> | undefined) => {
		if (typeof row?.job_id === 'string' && pendingIds.has(row.job_id) && typeof row.description_json === 'string') {
			pendingPlanBytes += Buffer.byteLength(row.description_json);
		}
	};
	const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
	const observeAll = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		const rows = all.call(this, ...args);
		rows.forEach(observe);
		return rows;
	});
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const observeGet = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		observe(row);
		return row;
	});
	try {
		const first = await service.claimNext(current);
		assert.ok(first);
		assert.equal(first.jobId, jobs[0]);
		context.diagnostic(`Later delivery description bytes returned for the first claim: ${String(pendingPlanBytes)}`);
		assert.equal(pendingPlanBytes, 0);
		await service.cancel(first.jobId);
		const next = await service.claimNext(authority(deferred));
		assert.ok(next);
		assert.equal(next.jobId, pending[0]?.jobId);
		assert.deepEqual(next.description, deferred);
		assert.equal(pendingPlanBytes, Buffer.byteLength(JSON.stringify(deferred)));
		await service.releaseClaim(next.claimId);
	} finally { observeAll.mock.restore(); observeGet.mock.restore(); }
});

test('native queue claims reuse the statements for ordered and targeted jobs', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const [first, second] = fixture.jobs;
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	try {
		for (let cycle = 0; cycle < 4; cycle++) {
			for (const target of [undefined, second]) {
				const claim = await fixture.claim(target);
				assert.ok(claim);
				assert.equal(claim.jobId, target ?? first);
				assert.deepEqual(claim.description, deliveryDescription(fixture.grantId));
				await fixture.service.releaseClaim(claim.claimId);
			}
		}
	} finally { prepare.mock.restore(); }
	const sql = prepare.mock.calls.map(({ arguments: [query] }) => String(query));
	const orderedReads = sql.filter(query => query.startsWith("SELECT job_id FROM delivery_queue WHERE state = 'queued'"));
	const candidateReads = sql.filter(query => query.includes('project_id, description_json FROM delivery_queue WHERE job_id = ?'));
	assert.deepEqual([orderedReads.length, candidateReads.length], [1, 1]);
	assert.deepEqual(fixture.service.list({ currentProjectIdentity: PROJECT }).entries.map(({ attempt, state }) => [attempt, state]),
		[[4, 'queued'], [4, 'queued']]);
});

test('a paused delivery preflight skips decoding the renderer plan', async context => {
	const fixture = await deliveryClaimFixture(context, 1);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Delivery with programme notes', projectIdentity: PROJECT, destinationGrantId: fixture.grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const job = await fixture.service.enqueue(description, null, admission(description));
	const current = authority(description);
	const parse = JSON.parse;
	let decodedBytes = 0;
	const observe = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === description.planPayload) decodedBytes += Buffer.byteLength(value);
		return parse(value, reviver) as unknown;
	});
	try {
		fixture.gateRevalidation();
		const holding = fixture.service.claimNext(current, job.jobId);
		try {
			await fixture.revalidating;
			fixture.service.pause();
		} finally { fixture.releaseRevalidation(); }
		assert.equal(await holding, null);
		assert.equal(decodedBytes, 2 * Buffer.byteLength(description.planPayload), 'the blocked claim only verifies the saved plan payload and current authority');
	} finally { observe.mock.restore(); }
	fixture.service.resume();
	const claim = await fixture.service.claimNext(current, job.jobId);
	assert.ok(claim);
	assert.deepEqual(claim.plan, parse(description.planPayload) as unknown);
	await sealDelivery(fixture.service, claim.claimId);
	assert.equal((await completeDelivery(fixture.service, claim)).state, 'completed');
});

test('cancelling and retrying an unstarted delivery do not load its plan or prior report', async context => {
	const { service, grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Programme', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const queued = await service.enqueue(description, null, admission(description));
	const current = authority(description);
	const first = await service.claimNext(current, queued.jobId);
	assert.ok(first);
	const report = {
		...result(description).report,
		items: createFixtureArray(96, (clip) => ({
			code: 'rendered-source', severity: 'info' as const, disposition: 'preserved' as const,
			scope: { clip }, data: { details: 'Recorded output from the exact authored source.' },
		})),
		counts: { preserved: 96, converted: 0, missing: 0, omitted: 0 },
	};
	await service.fail(first.claimId, 'encode-failed', report);
	const failed = service.list({ currentProjectIdentity: PROJECT }).entries.find(({ jobId }) => jobId === queued.jobId);
	assert.ok(failed);
	assert.equal(failed.state, 'failed');
	assert.deepEqual(failed.reportHistory, [{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report }]);

	let descriptionBytes = 0;
	let reportBytes = 0;
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const observation = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (row?.job_id === queued.jobId) {
			if (typeof row.description_json === 'string') descriptionBytes += Buffer.byteLength(row.description_json);
			if (typeof row.report_json === 'string') reportBytes += Buffer.byteLength(row.report_json);
		}
		return row;
	});
	try {
		service.retry(queued.jobId);
		await service.cancel(queued.jobId);
		service.retry(queued.jobId);
	} finally { observation.mock.restore(); }
	context.diagnostic(`Payload bytes read during retry and cancel: ${JSON.stringify({ descriptionBytes, reportBytes })}`);
	assert.deepEqual({ descriptionBytes, reportBytes }, { descriptionBytes: 0, reportBytes: 0 });

	const retry = await service.claimNext(current, queued.jobId);
	assert.ok(retry);
	assert.deepEqual(retry.description, description);
	await sealDelivery(service, retry.claimId);
	const completed = await completeDelivery(service, retry);
	assert.equal(completed.state, 'completed');
	assert.deepEqual(completed.reportHistory.slice(0, 1), failed.reportHistory);
	assert.equal(completed.reportHistory[1]?.attempt, 2);
	assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
});

test('releasing and failing active claims do not load their delivery plans', async context => {
	const { service, grantId, outputRoot, privateStagingRoot } = await deliveryClaimFixture(context, 0);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Programme', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const queued = await service.enqueue(description, null, admission(description));
	const current = authority(description);
	const first = await service.claimNext(current, queued.jobId);
	assert.ok(first);
	await sealDelivery(service, first.claimId);
	const bytes = { released: 0, failed: 0 };
	let phase: keyof typeof bytes | null = 'released';
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const observation = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (phase && row?.job_id === queued.jobId && typeof row.description_json === 'string') {
			bytes[phase] += Buffer.byteLength(row.description_json);
		}
		return row;
	});
	const report = result(description).report;
	try {
		await service.releaseClaim(first.claimId);
		phase = null;
		assert.deepEqual(await readdir(privateStagingRoot), []);
		const second = await service.claimNext(current, queued.jobId);
		assert.ok(second);
		assert.notEqual(second.claimId, first.claimId);
		await sealDelivery(service, second.claimId);
		phase = 'failed';
		await service.fail(second.claimId, 'encode-failed', report);
	} finally { observation.mock.restore(); }
	const failed = service.list({ currentProjectIdentity: PROJECT }).entries.find(({ jobId }) => jobId === queued.jobId);
	assert.ok(failed);
	assert.equal(failed.state, 'failed');
	assert.deepEqual(failed.reportHistory, [{ attempt: 2, outcome: 'failed', failureCode: 'encode-failed', report }]);
	assert.deepEqual(await readdir(outputRoot), []);
	assert.deepEqual(await readdir(privateStagingRoot), []);
	context.diagnostic(`Delivery plan bytes read during claim retirement: ${JSON.stringify(bytes)}`);
	assert.deepEqual(bytes, { released: 0, failed: 0 });
});

test('claiming a delivery retry reads its exact plan without transferring the prior report', async context => {
	const { service, jobs, claim, grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	const first = await claim(jobs[0]);
	assert.ok(first);
	const report = {
		...result(first.description).report,
		items: createFixtureArray(192, (clip) => ({
			code: 'rendered-source', severity: 'info' as const, disposition: 'preserved' as const,
			scope: { clip }, data: { details: 'Recorded output from the exact authored source.' },
		})),
		counts: { preserved: 192, missing: 0, converted: 0, omitted: 0 },
	};
	await service.fail(first.claimId, 'encode-failed', report);
	service.retry(first.jobId);
	const transferred = { description: 0, report: 0 };
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const observe = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (row?.job_id === first.jobId) {
			if (typeof row.description_json === 'string') transferred.description += Buffer.byteLength(row.description_json);
			if (typeof row.report_json === 'string') transferred.report += Buffer.byteLength(row.report_json);
		}
		return row;
	});
	const targeted = await claim(first.jobId).finally(() => observe.mock.restore());
	assert.ok(targeted);
	assert.deepEqual(targeted.description, first.description);
	assert.equal(transferred.description, Buffer.byteLength(JSON.stringify(first.description)));
	context.diagnostic(`Prior report bytes read while claiming a retry: ${String(transferred.report)}`);
	assert.equal(transferred.report, 0);
	await service.releaseClaim(targeted.claimId);
	const queued = await service.claimNext(authority(deliveryDescription(grantId)));
	assert.ok(queued);
	assert.equal(queued.jobId, first.jobId);
	await sealDelivery(service, queued.claimId);
	const completed = await completeDelivery(service, queued);
	assert.equal(completed.state, 'completed');
	assert.deepEqual(completed.reportHistory[0], { attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report });
	assert.equal(completed.reportHistory[1]?.attempt, 3);
	assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
});

test('completed queue results parse once while exact persisted result and description changes remain live', async context => {
	const { service, jobs, enqueue, claim, outputRoot, grantId } = await deliveryClaimFixture(context, 0);
	const jobIds = [...jobs];
	while (jobIds.length < 12) jobIds.push((await enqueue()).jobId);
	const completed: SoundscaperDeliverySummary[] = [];
	let originalDescription: string | undefined;
	for (const [index, jobId] of jobIds.entries()) {
		const admitted = await claim(jobId);
		assert.ok(admitted);
		originalDescription ??= JSON.stringify(admitted.description);
		const fileName = `master-${String(index)}.wav`;
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const { writeId } = await service.beginWrite({ claimId: admitted.claimId, fileName, size: bytes.byteLength });
		await service.writeChunk({ writeId, offset: 0, bytes });
		await service.finishWrite(writeId);
		const report = {
			...result(admitted.description).report,
			items: createFixtureArray(256, (clip) => ({
				code: 'rendered-source', severity: 'info' as const, disposition: 'preserved' as const,
				scope: { track: fileName, clip }, data: { details: 'Recorded output from the exact authored source.' },
			})),
			counts: { preserved: 256, converted: 0, missing: 0, omitted: 0 },
		};
		const currentAuthority = { projectIdentity: PROJECT, planFingerprint: admitted.description.planFingerprint };
		completed.push(await service.complete({ claimId: admitted.claimId, report,
			currentAuthority, revalidateAuthority: () => currentAuthority }));
	}
	assert.ok(originalDescription);
	const [first] = completed;
	assert.ok(first?.result);
	const list = () => service.list({ currentProjectIdentity: PROJECT }).entries;
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
	const rows = database.prepare('SELECT result_json FROM delivery_queue ORDER BY position').all();
	const resultTexts = new Set(rows.map(({ result_json }) => String(result_json)));
	assert.equal(resultTexts.size, completed.length);
	const parse = JSON.parse;
	let resultParses = 0;
	let parsedBytes = 0;
	const observed = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (resultTexts.has(value)) { resultParses++; parsedBytes += Buffer.byteLength(value); }
		return parse(value, reviver);
	});
	try {
		for (let refresh = 0; refresh < 6; refresh++) {
			const entries = list();
			assert.deepEqual(entries, completed);
			assert.equal(Reflect.set(entries[0]!.result!.report.items[0]!.data, 'details', 'mutated by caller'), false);
		}
	} finally { observed.mock.restore(); }
	assert.equal(resultParses, completed.length);
	assert.equal(parsedBytes, [...resultTexts].reduce((total, text) => total + Buffer.byteLength(text), 0));

	const exact = String(rows[0]?.result_json);
	const changed = exact.replace('Recorded output', 'Measured output');
	assert.notEqual(changed, exact);
	assert.equal(Buffer.byteLength(changed), Buffer.byteLength(exact));
	const updateResult = database.prepare('UPDATE delivery_queue SET result_json = ? WHERE job_id = ?');
	updateResult.run(changed, first.jobId);
	assert.deepEqual(list()[0]?.result, JSON.parse(changed));
	updateResult.run(changed.replace('"preserved":256', '"preserved":255'), first.jobId);
	assert.throws(list, /report counts/u);
	updateResult.run(exact, first.jobId);

	const changedPlan = createSoundscaperDeliveryDescriptionV1({ label: first.label, destinationGrantId: grantId,
		projectIdentity: PROJECT, plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav' }, exportPlan: { format: 'wav', sampleRate: 44_100, range: 'project' },
		}),
	});
	const updateDescription = database.prepare('UPDATE delivery_queue SET description_json = ? WHERE job_id = ?');
	updateDescription.run(JSON.stringify(changedPlan), first.jobId);
	assert.throws(list, /different exact plan/u);
	updateDescription.run(JSON.stringify({ ...changedPlan, projectIdentity: { ...PROJECT, projectRevision: 18 } }), first.jobId);
	assert.throws(list, /different project identity/u);
	updateDescription.run(originalDescription, first.jobId);
	assert.deepEqual(list(), completed);
});
