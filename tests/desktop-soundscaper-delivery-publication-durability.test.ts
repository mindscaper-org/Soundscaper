/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import {
	inspectDeliveryFile,
	observeSoundscaperDeliveryRoot,
	syncSoundscaperRecoveredDelivery,
	syncSoundscaperDeliveryRootDirectory,
} from '../desktop/soundscaper-delivery-root.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { description, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';
import {
	createSoundscaperDeliveryFilesystemFixture,
} from './helpers/soundscaper-delivery-filesystem-fixture.ts';

test('Windows recovery flushes only the authenticated published file', { skip: process.platform !== 'win32' }, async (context) => {
	const rootPath = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-recovery-sync-'));
	context.after(() => rm(rootPath, { recursive: true, force: true }));
	const observed = await observeSoundscaperDeliveryRoot(rootPath);
	const root = {
		grantId: '1'.repeat(48), rootPath: observed.canonicalPath,
		volumeIdentity: observed.volumeIdentity, directoryIdentity: observed.directoryIdentity,
		authorizedAtMs: 1, revokedAtMs: null,
	};
	const file = join(rootPath, 'master.wav');
	await writeFile(file, 'original bytes');
	const inspection = await inspectDeliveryFile(root, 'master.wav');
	assert.ok(inspection);
	const fences: string[] = [];
	await syncSoundscaperRecoveredDelivery(root, 'master.wav', inspection, (operation) => { fences.push(operation); });
	assert.ok(fences.includes('directory-sync'));
	await rename(file, join(rootPath, 'original.wav'));
	await copyFile(join(rootPath, 'original.wav'), file);
	await assert.rejects(syncSoundscaperRecoveredDelivery(root, 'master.wav', inspection), /changed before its durability barrier/u);
});

test('publication durably syncs the destination directory before advancing its journal', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-durability-'));
	const outputRoot = join(root, 'outputs');
	await mkdir(outputRoot);
	context.after(async () => { await rm(root, { recursive: true, force: true }); });
	let permitDurability = false;
	let durabilityAttempts = 0;
	const databasePath = join(root, 'delivery.sqlite');
	const filesystem = createSoundscaperDeliveryFilesystemFixture(join(root, 'private-staging'));
	const start = (beforeFileFence?: (operation: string) => void) => SoundscaperDeliveryService.start({
		databasePath, filesystem,
		readProjectIdentity: async () => description().projectIdentity,
		...(beforeFileFence ? { beforeFileFence } : {}),
	});
	const service = await start((operation) => {
		if (operation !== 'directory-sync') return;
		durabilityAttempts += 1;
		if (!permitDurability) throw new Error('injected directory durability refusal');
	});
	const grant = await service.authorizeRoot(outputRoot);
	const queuedDescription = deliveryDescription(grant.grantId);
	await service.enqueue(queuedDescription, null, admission(queuedDescription));
	const claim = await service.claimNext(authority(queuedDescription));
	const writer = await service.beginWrite({ claimId: claim!.claimId, fileName: 'durable.wav', size: 4 });
	await service.writeChunk({ writeId: writer.writeId, offset: 0, bytes: new Uint8Array([1, 2, 3, 4]) });
	await service.finishWrite(writer.writeId);
	const report = {
		...result(claim!.description, 4, undefined, 'durable.wav').report,
		items: Array.from({ length: 192 }, (_, clip) => ({
			code: 'rendered-source', severity: 'info' as const, disposition: 'preserved' as const,
			scope: { clip }, data: { details: 'Recorded output from the exact authored source.' },
		})),
		counts: { preserved: 192, missing: 0, converted: 0, omitted: 0 },
	};
	await assert.rejects(service.complete({
		claimId: claim!.claimId,
		report,
		currentAuthority: authority(queuedDescription),
		revalidateAuthority: () => authority(queuedDescription),
	}), /directory durability refusal/u);
	assert.ok(durabilityAttempts >= 2, 'publication and prepared settlement both require the barrier');
	assert.equal(service.list().entries[0]?.state, 'running');
	permitDurability = true;
	const journalReads = { lookups: 0, receiptBytes: 0 };
	const get: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['get']> = StatementSync.prototype.get;
	const observe = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: SQLInputValue[]) {
		const row = get.call(this, ...args);
		if (this.sourceSQL.includes('FROM delivery_publication_journal WHERE job_id = ?')) {
			journalReads.lookups++;
			if (typeof row?.result_json === 'string') journalReads.receiptBytes += Buffer.byteLength(row.result_json);
		}
		return row;
	});
	try { await service.close(); } finally { observe.mock.restore(); }
	const recovered = await start();
	try {
		const completed = recovered.list().entries[0];
		assert.ok(completed);
		assert.equal(completed.state, 'completed');
		assert.deepEqual(completed.report, report);
		assert.deepEqual([...await readFile(join(outputRoot, 'durable.wav'))], [1, 2, 3, 4]);
	} finally { await recovered.close(); }
	context.diagnostic(`Publication journal reads at shutdown: ${JSON.stringify(journalReads)}`);
	assert.deepEqual(journalReads, { lookups: 1, receiptBytes: 0 });
});

for (const retirement of ['fail', 'release', 'cancel', 'revoke', 'cancel-before-link', 'cancel-after-detach', 'fail-after-inspection-refusal'] as const) {
	test(`publication retirement resolves an outstanding receipt for ${retirement}`, async context => {
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-resolve-receipt-'));
		const output = join(root, 'outputs');
		const detached = join(root, 'detached');
		const databasePath = join(root, 'delivery.sqlite');
		const linked = retirement !== 'cancel-before-link';
		let permitInspection = linked;
		let permitDurability = false;
		let detachOnInspection = false;
		await mkdir(output);
		const filesystem = createSoundscaperDeliveryFilesystemFixture(join(root, 'private'));
		const service = await SoundscaperDeliveryService.start({
			databasePath, readProjectIdentity: () => description().projectIdentity,
			filesystem: {
				...filesystem,
				async inspectFinal(...args) {
					if (!permitInspection) throw new Error('injected final inspection refusal');
					if (detachOnInspection) {
						detachOnInspection = false;
						await rename(output, detached);
						return null;
					}
					return filesystem.inspectFinal(...args);
				},
			},
			beforeFileFence(operation) {
				if (!permitDurability && operation === 'directory-sync') throw new Error('injected directory durability refusal');
			},
		});
		context.after(async () => {
			try { await service.close(); } finally { await rm(root, { force: true, recursive: true }); }
		});
		const { grantId } = await service.authorizeRoot(output);
		const request = deliveryDescription(grantId);
		const current = authority(request);
		const { jobId } = await service.enqueue(request, null, admission(request));
		const claim = await service.claimNext(current, jobId);
		assert.ok(claim);
		await sealDelivery(service, claim.claimId);
		const expected = result(request, 4, undefined, 'preflight.wav');
		await assert.rejects(service.complete({ claimId: claim.claimId, report: expected.report, currentAuthority: current,
			revalidateAuthority() {
				if (!linked) throw new Error('injected interruption before link');
				return current;
			},
		}), /injected (?:final inspection|directory durability) refusal/u);
		using database = new DatabaseSync(databasePath);
		const journal = database.prepare('SELECT phase FROM delivery_publication_journal WHERE job_id = ?');
		assert.equal(journal.get(jobId)?.phase, 'prepared');
		assert.equal(service.list().entries[0]?.state, 'running');
		const final = join(output, expected.publication.fileName);
		const inode = linked ? (await stat(final, { bigint: true })).ino : null;
		permitInspection = true;
		permitDurability = true;
		if (retirement === 'fail' || retirement === 'fail-after-inspection-refusal') {
			if (retirement === 'fail-after-inspection-refusal') {
				permitInspection = false;
				await assert.rejects(service.fail(claim.claimId, 'renderer-reported-failure'), /injected final inspection refusal/u);
				assert.equal(service.list().entries[0]?.state, 'running');
				assert.equal(journal.get(jobId)?.phase, 'prepared');
				permitInspection = true;
			}
			await service.fail(claim.claimId, 'renderer-reported-failure');
		} else if (retirement === 'release') await service.releaseClaim(claim.claimId);
		else if (retirement === 'revoke') {
			assert.equal(await service.revokeRoot(grantId), true);
			assert.equal(service.list().entries[0]?.state, 'needs-authorization');
			assert.equal(journal.get(jobId)?.phase, 'prepared');
			await service.reauthorizeRoot(grantId, output);
		} else if (retirement === 'cancel-after-detach') {
			detachOnInspection = true;
			await service.cancel(jobId);
			assert.equal(service.list().entries[0]?.state, 'needs-authorization');
			assert.equal(journal.get(jobId)?.phase, 'prepared');
			await rename(detached, output);
			await service.reauthorizeRoot(grantId, output);
		} else await service.cancel(jobId);

		const settled = service.list().entries[0];
		assert.equal(settled?.state, linked ? 'completed' : 'cancelled');
		assert.equal(journal.get(jobId), undefined);
		assert.deepEqual(await readdir(join(root, 'private')), []);
		if (linked) {
			assert.deepEqual(settled.result, expected);
			assert.deepEqual(settled.reportHistory, [{ attempt: 1, outcome: 'completed', failureCode: null, report: expected.report }]);
			assert.equal((await stat(final, { bigint: true })).ino, inode);
			assert.deepEqual([...await readFile(final)], [1, 2, 3, 4]);
		} else assert.deepEqual(await readdir(output), []);
	});
}

test('final file inspection sizes its read buffer to the artifact', async context => {
	const rootPath = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-inspection-buffer-'));
	context.after(() => rm(rootPath, { recursive: true, force: true }));
	const observed = await observeSoundscaperDeliveryRoot(rootPath);
	const root = {
		grantId: '1'.repeat(48), rootPath: observed.canonicalPath,
		volumeIdentity: observed.volumeIdentity, directoryIdentity: observed.directoryIdentity,
		authorizedAtMs: 1, revokedAtMs: null,
	};
	const artifacts = [0, 4, 192 * 1024, 1024 * 1024 + 17].map((length, index) => ({
		name: `output-${String(index)}.wav`, bytes: Buffer.alloc(length, index + 1),
	}));
	for (const { name, bytes } of artifacts) await writeFile(join(rootPath, name), bytes);
	const allocated: number[] = [];
	const allocate = Buffer.allocUnsafe;
	const probe = context.mock.method(Buffer, 'allocUnsafe', (length: number) => {
		if (new Error().stack?.includes('at inspectDeliveryFileHandle')) allocated.push(length);
		return allocate(length);
	});
	try {
		for (const { name, bytes } of artifacts) {
			const inspection = await inspectDeliveryFile(root, name);
			assert.equal(inspection?.byteLength, bytes.length);
			assert.equal(inspection.sha256, createHash('sha256').update(bytes).digest('hex'));
			assert.equal(inspection.volumeIdentity, observed.volumeIdentity);
		}
	} finally { probe.mock.restore(); }
	assert.deepEqual(allocated, [1, 4, 192 * 1024, 1024 * 1024]);
});

test('a fence failure immediately after open does not leak delivery file handles', async (context) => {
	const rootPath = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-fd-'));
	context.after(() => rm(rootPath, { recursive: true, force: true }));
	await writeFile(join(rootPath, 'master.wav'), new Uint8Array([1, 2, 3, 4]));
	const observed = await observeSoundscaperDeliveryRoot(rootPath);
	const root = Object.freeze({
		grantId: '1'.repeat(48), rootPath: observed.canonicalPath,
		volumeIdentity: observed.volumeIdentity, directoryIdentity: observed.directoryIdentity,
		authorizedAtMs: 1, revokedAtMs: null,
	});
	let before: number;
	try { before = (await readdir('/proc/self/fd')).length; } catch { context.skip('/proc/self/fd is unavailable'); return; }
	for (let index = 0; index < 25; index += 1) {
		await assert.rejects(syncSoundscaperDeliveryRootDirectory(root, (operation) => {
			if (operation === 'directory-open') throw new Error('fenced');
		}), /fenced|durability/iu);
		await assert.rejects(inspectDeliveryFile(root, 'master.wav', (operation) => {
			if (operation === 'inspect-open') throw new Error('fenced');
		}), /fenced/iu);
	}
	const after = (await readdir('/proc/self/fd')).length;
	assert.ok(after <= before + 2, `delivery fence failures leaked ${String(after - before)} descriptors`);
});

function deliveryDescription(destinationGrantId: string) {
	return createSoundscaperDeliveryDescriptionV1({
		label: 'Album master', projectIdentity: description().projectIdentity, destinationGrantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', sampleRate: 48_000 },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
}

function authority(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprint: value.planFingerprint,
	});
}

function admission(value: ReturnType<typeof deliveryDescription>) {
	return Object.freeze({
		projectIdentity: value.projectIdentity,
		planFingerprints: Object.freeze([value.planFingerprint]),
		saved: true as const, clean: true as const, named: true as const,
	});
}
