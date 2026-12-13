/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc } from '../desktop/soundscaper-delivery-main-ipc.ts';
import type { SoundscaperDeliverySummary } from '../desktop/soundscaper-delivery-service-contract.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, deliveryClaimFixture } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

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
			const descriptions = Array.from({ length: 32 }, (_, index) => createSoundscaperDeliveryDescriptionV1({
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
				}
			} finally { observation.mock.restore(); }
			const report = result(first).report;
			await service.fail(claim.claimId, 'encode-failed', report);
			assert.deepEqual((await list()).entries[0]?.reportHistory, [{ attempt: 1, outcome: 'failed', failureCode: 'encode-failed', report }]);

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
