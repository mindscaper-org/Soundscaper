/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { link, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createTestTempDirectory } from './helpers/test-temp-directory.ts';
import {
	acquireSoundscaperDeliveryWriterLease, initializeSoundscaperDeliveryDatabase,
	releaseSoundscaperDeliveryWriterLease,
} from '../desktop/soundscaper-delivery-database.ts';
import { SoundscaperDeliveryQueueRepository } from '../desktop/soundscaper-delivery-queue-repository.ts';
import { SoundscaperDeliveryRootStore } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import type { DeliveryReport } from '../src/common/editor/delivery-report.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import {
	createSoundscaperPersistentAudioDeliveryPlanV1,
} from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { description, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import {
	createSoundscaperDeliveryFilesystemFixture,
} from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('startup renews its delivery writer lease throughout interrupted-job recovery', async (context) => {
	const fixture = await interruptedJobFixture(context);
	const runtimeSetInterval = globalThis.setInterval;
	let renew: (() => void) | undefined;
	context.mock.method(globalThis, 'setInterval', (callback: () => void, delay: number) => {
		renew = callback;
		return runtimeSetInterval(callback, delay);
	});
	let now = 1_000;
	const service = await SoundscaperDeliveryService.start({
		...fixture.options,
		now: () => now,
		observeRoot: async () => {
			await Promise.resolve();
			now = 21_000;
			renew?.();
			now = 31_001;
			return fixture.observedRoot;
		},
	});
	try { assert.equal(service.list().entries[0]?.state, 'waiting-for-project'); }
	finally { await service.close(); }
});

test('a delivery startup that fails during recovery releases its writer lease immediately', async (context) => {
	const fixture = await interruptedJobFixture(context);
	let nowFailed = false;
	await assert.rejects(SoundscaperDeliveryService.start({
		...fixture.options,
		now: () => {
			if (nowFailed) throw new Error('test recovery clock failed');
			return 1_000;
		},
		observeRoot: () => {
			nowFailed = true;
			return Promise.resolve(fixture.observedRoot);
		},
	}), /test recovery clock failed/u);
	const service = await SoundscaperDeliveryService.start({
		...fixture.options, now: () => 1_000, observeRoot: () => Promise.resolve(fixture.observedRoot),
	});
	await service.close();
});

test('startup blocks ambiguous finals and foreign recovery stages without stopping other jobs', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-recovery-adversarial-'));
	const outputRoot = join(root, 'outputs');
	const privateRoot = join(root, 'private-staging');
	const databasePath = join(root, 'delivery.sqlite');
	await mkdir(outputRoot);
	const session: { service?: SoundscaperDeliveryService } = {};
	context.after(async () => {
		try { await session.service?.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	let finalInspections = 0;
	const baseFilesystem = createSoundscaperDeliveryFilesystemFixture(privateRoot);
	const filesystem = Object.freeze({
		...baseFilesystem,
		inspectFinal: (...args: Parameters<typeof baseFilesystem.inspectFinal>) => {
			finalInspections += 1;
			return baseFilesystem.inspectFinal(...args);
		},
	});
	const start = () => SoundscaperDeliveryService.start({
		databasePath, filesystem,
		readProjectIdentity: async () => description().projectIdentity,
	});
	const service = await start();
	session.service = service;
	const grant = await service.authorizeRoot(outputRoot);
	const database = new DatabaseSync(databasePath);
	const prepared = [] as Array<Readonly<{ jobId: string; finalName: string; recoveryToken: string }>>;
	const journalTexts = new Set<string>();
	const planTexts = new Set<string>();
	const results = new Map<string, ReturnType<typeof result>>();
	const audio = Uint8Array.of(1, 2, 3, 4);
	for (const finalName of ['symlink.wav', 'directory.wav', 'foreign-stage.wav', 'continues.wav', 'linked.wav', 'foreign-copy.wav']) {
		const measure = finalName === 'linked.wav' || finalName === 'foreign-copy.wav';
		const queuedDescription = deliveryDescription(grant.grantId, finalName, measure ? `${finalName}-${'x'.repeat(32 * 1_024)}` : '');
		const queued = await service.enqueue(queuedDescription, null, admission(queuedDescription));
		const claim = await service.claimNext(authority(queuedDescription));
		const writer = await service.beginWrite({ claimId: claim!.claimId, fileName: finalName, size: 4 });
		await service.writeChunk({ writeId: writer.writeId, offset: 0, bytes: audio });
		await service.finishWrite(writer.writeId);
		const row = database.prepare('SELECT * FROM delivery_queue WHERE job_id = ?')
			.get(queued.jobId) as Record<string, unknown>;
		const candidate = result(queuedDescription, audio.length, String(row.staged_sha256), finalName);
		const report: DeliveryReport = measure ? {
			...candidate.report,
			items: createFixtureArray(240, (clip) => ({
				code: 'converted-source', severity: 'info', disposition: 'converted',
				scope: { track: finalName, clip }, data: { details: 'Converted the exact source to the destination project sample rate.' },
			})),
			counts: { preserved: 0, converted: 240, missing: 0, omitted: 0 },
		} : candidate.report;
		const expected = { ...candidate, report };
		const serialized = JSON.stringify(expected);
		if (measure) {
			journalTexts.add(serialized);
			planTexts.add(queuedDescription.planPayload);
			results.set(finalName, expected);
		}
		database.prepare(`
			INSERT INTO delivery_publication_journal (
				job_id, staging_name, final_name, byte_length, sha256, result_json, phase, created_at_ms
			) VALUES (?, ?, ?, ?, ?, ?, 'prepared', ?)
		`).run(
			queued.jobId, String(row.staging_name), finalName,
			Number(row.staged_byte_length), String(row.staged_sha256),
			serialized,
			prepared.length + 1,
		);
		// Let this single-writer fixture prepare the next row; all journal rows are
		// restored to their interrupted running state before the owner closes.
		database.prepare("UPDATE delivery_queue SET state = 'failed', last_failure_code = 'fixture-hold' WHERE job_id = ?")
			.run(queued.jobId);
		prepared.push(Object.freeze({
			jobId: queued.jobId, finalName, recoveryToken: String(row.staging_recovery_token),
		}));
	}
	database.exec("UPDATE delivery_queue SET state = 'running', last_failure_code = NULL WHERE job_id IN (SELECT job_id FROM delivery_publication_journal)");
	database.exec(`
		UPDATE delivery_writer_lease SET lease_id = 'crash-takeover',
			fencing_token = fencing_token + 1, owner_process_id = 999,
			owner_instance_id = 'crash-takeover', expires_at_ms = 9999999999999
		WHERE singleton = 1
	`);
	await service.close();
	database.exec('UPDATE delivery_writer_lease SET active = 0, expires_at_ms = 0 WHERE singleton = 1');
	database.close();
	await writeFile(join(root, 'foreign-target.wav'), Uint8Array.of(8, 8, 8, 8));
	await symlink(join(root, 'foreign-target.wav'), join(outputRoot, prepared[0]!.finalName));
	await mkdir(join(outputRoot, prepared[1]!.finalName));
	const foreignStagePath = join(privateRoot, `${prepared[2]!.recoveryToken}.stage`);
	const identityBeforeTamper = await stat(foreignStagePath, { bigint: true });
	await writeFile(foreignStagePath, Uint8Array.of(9, 9, 9, 9));
	const identityAfterTamper = await stat(foreignStagePath, { bigint: true });
	assert.equal(identityAfterTamper.ino, identityBeforeTamper.ino,
		'the adversary changes sealed bytes in place without changing inode identity');
	const linked = prepared[4]!;
	const foreign = prepared[5]!;
	const authenticStagePath = join(privateRoot, `${linked.recoveryToken}.stage`);
	const authenticFinalPath = join(outputRoot, linked.finalName);
	const foreignFinalPath = join(outputRoot, foreign.finalName);
	await link(authenticStagePath, authenticFinalPath);
	await writeFile(foreignFinalPath, audio);
	const foreignFinalIdentity = await stat(foreignFinalPath, { bigint: true });
	const foreignStageIdentity = await stat(join(privateRoot, `${foreign.recoveryToken}.stage`), { bigint: true });
	assert.notEqual(foreignFinalIdentity.ino, foreignStageIdentity.ino);
	const parse = JSON.parse;
	const observed = { journalParses: 0, journalBytes: 0, planParses: 0, planBytes: 0 };
	const probe = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (journalTexts.has(value)) { observed.journalParses++; observed.journalBytes += Buffer.byteLength(value); }
		if (planTexts.has(value)) { observed.planParses++; observed.planBytes += Buffer.byteLength(value); }
		return parse(value, reviver) as unknown;
	});

	const recovered = await start().finally(() => { probe.mock.restore(); });
	session.service = recovered;
	assert.ok(finalInspections >= prepared.length,
		'crash recovery inspects every final through the authenticated filesystem authority');
	const entries = new Map(recovered.list().entries.map((entry) => [entry.jobId, entry]));
	assert.equal(entries.get(prepared[0]!.jobId)?.lastFailureCode, 'publication-conflict');
	assert.equal(entries.get(prepared[1]!.jobId)?.lastFailureCode, 'publication-conflict');
	assert.equal(entries.get(prepared[2]!.jobId)?.lastFailureCode, 'staging-ownership-lost');
	assert.equal(entries.get(prepared[3]!.jobId)?.state, 'waiting-for-project');
	assert.equal(entries.get(prepared[3]!.jobId)?.lastFailureCode, null);
	assert.equal(entries.get(linked.jobId)?.state, 'completed');
	assert.deepEqual(entries.get(linked.jobId)?.result, results.get(linked.finalName));
	assert.deepEqual(entries.get(linked.jobId)?.report, results.get(linked.finalName)?.report);
	assert.deepEqual(entries.get(linked.jobId)?.reportHistory, [{
		attempt: 1, outcome: 'completed', failureCode: null, report: results.get(linked.finalName)?.report,
	}]);
	assert.equal(entries.get(foreign.jobId)?.lastFailureCode, 'publication-conflict');
	assert.equal(entries.get(foreign.jobId)?.result, null);
	assert.deepEqual(entries.get(foreign.jobId)?.report, results.get(foreign.finalName)?.report);
	assert.deepEqual(entries.get(foreign.jobId)?.reportHistory, [{
		attempt: 1, outcome: 'failed', failureCode: 'publication-conflict', report: results.get(foreign.finalName)?.report,
	}]);
	assert.deepEqual(new Uint8Array(await readFile(authenticFinalPath)), audio);
	assert.deepEqual(new Uint8Array(await readFile(foreignFinalPath)), audio);
	await assert.rejects(stat(authenticStagePath), { code: 'ENOENT' });
	assert.equal((await lstat(join(outputRoot, prepared[0]!.finalName))).isSymbolicLink(), true);
	assert.equal((await lstat(join(outputRoot, prepared[1]!.finalName))).isDirectory(), true);
	assert.deepEqual([...await readFile(foreignStagePath)], [9, 9, 9, 9]);
	await recovered.close();
	assert.deepEqual(observed, {
		journalParses: journalTexts.size, journalBytes: [...journalTexts].reduce((sum, text) => sum + Buffer.byteLength(text), 0),
		planParses: planTexts.size * 2, planBytes: [...planTexts].reduce((sum, text) => sum + 2 * Buffer.byteLength(text), 0),
	});
});

async function interruptedJobFixture(context: test.TestContext) {
	const root = await createTestTempDirectory(context, 'soundscaper-delivery-recovery-lease-');
	const databasePath = join(root, 'delivery.sqlite');
	const database = new DatabaseSync(databasePath);
	const observedRoot = { canonicalPath: join(root, 'outputs'), volumeIdentity: 'volume', directoryIdentity: 'dir' };
	try {
		initializeSoundscaperDeliveryDatabase(database);
		const lease = acquireSoundscaperDeliveryWriterLease(database, {
			leaseId: 'interrupted-lease', instanceId: 'interrupted-instance', processId: 1, nowMs: 1_000,
		});
		const repository = new SoundscaperDeliveryQueueRepository(database, () => lease, () => 1_000);
		const grant = new SoundscaperDeliveryRootStore(database).authorize(observedRoot, 1_000);
		const jobId = 'a'.repeat(48);
		repository.insert([{ jobId, description: deliveryDescription(grant.grantId, 'Interrupted job'), batch: null }]);
		assert.equal(repository.claim(jobId, 'b'.repeat(48)), true);
		releaseSoundscaperDeliveryWriterLease(database, lease);
	} finally { database.close(); }
	return {
		observedRoot,
		options: {
			databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private-staging')),
			readProjectIdentity: () => description().projectIdentity,
		},
	};
}

function deliveryDescription(destinationGrantId: string, label: string, programmeNotes?: string) {
	return createSoundscaperDeliveryDescriptionV1({
		label, projectIdentity: description().projectIdentity, destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate: 48_000, ...(programmeNotes ? { programmeNotes } : {}) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
}

function authority(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity, planFingerprint: value.planFingerprint,
	});
}

function admission(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity, planFingerprints: Object.freeze([value.planFingerprint]),
		saved: true as const, clean: true as const, named: true as const,
	});
}
