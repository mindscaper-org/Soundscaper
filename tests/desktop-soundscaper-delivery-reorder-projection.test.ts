/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc } from '../desktop/soundscaper-delivery-main-ipc.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { createTestTempDirectory } from './helpers/test-temp-directory.ts';

test('ordinary queue reorder reads only order and state while preserving saved plans', async context => {
	const root = await createTestTempDirectory(context, 'soundscaper-delivery-reorder-');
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
			const grant = await handlers.get(CHANNELS.selectRoot)!(owner) as { grantId: string };
			const notes = 'x'.repeat(32 * 1_024);
			const descriptions = createFixtureArray(130, (index) => createSoundscaperDeliveryDescriptionV1({
				label: `Master ${index + 1}`, projectIdentity: PROJECT, destinationGrantId: grant.grantId,
				plan: createSoundscaperPersistentAudioDeliveryPlanV1({
					settings: { format: 'wav', programmeNotes: `${index}-${notes}` },
					exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
				}),
			}));
			const queued = await service.enqueueBatch({
				items: descriptions.map(description => ({ description, batch: null })),
				admission: { projectIdentity: PROJECT, planFingerprints: descriptions.map(({ planFingerprint }) => planFingerprint), saved: true, clean: true, named: true },
			});
			const original = queued.map(({ jobId }) => jobId);
			const jobId = original[64];
			const reorder = async (position: number, target = jobId) => await handlers.get(CHANNELS.reorder)!(owner, { jobId: target, position });
			using database = new DatabaseSync(databasePath);
			const selectOrder = database.prepare('SELECT job_id FROM delivery_queue ORDER BY position');
			const selectPlans = database.prepare('SELECT job_id, description_json FROM delivery_queue ORDER BY job_id');
			const originalPlans = selectPlans.all();
			const observation = { selects: 0, orderRows: 0, descriptionRows: 0, descriptionBytes: 0 };
			const observeRow = (row: Record<string, SQLOutputValue> | undefined) => {
				if (row) observation.orderRows++;
				if (typeof row?.description_json === 'string') {
					observation.descriptionRows++;
					observation.descriptionBytes += Buffer.byteLength(row.description_json);
				}
			};
			const prepare = DatabaseSync.prototype.prepare;
			const readProbe = context.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
				const statement = prepare.call(this, sql);
				if (/^\s*SELECT\b.*\bFROM delivery_queue\b/su.test(sql)) {
					observation.selects++;
					const get = statement.get.bind(statement);
					const all = statement.all.bind(statement);
					context.mock.method(statement, 'get', (...parameters: SQLInputValue[]) => {
						const row = get(...parameters);
						observeRow(row);
						return row;
					});
					context.mock.method(statement, 'all', (...parameters: SQLInputValue[]) => {
						const rows = all(...parameters);
						rows.forEach(observeRow);
						return rows;
					});
				}
				return statement;
			});
			try { assert.equal(await reorder(63), true); } finally { readProbe.mock.restore(); }
			const reordered = [...original];
			[reordered[63], reordered[64]] = [jobId, original[63]];
			assert.deepEqual(selectOrder.all().map(row => row.job_id), reordered);
			assert.deepEqual(selectPlans.all(), originalPlans);
			const events = service.events().events;
			assert.deepEqual(events.filter(event => event.type === 'reordered').map(event => [event.jobId, event.state]), [[jobId, 'queued']]);
			await assert.rejects(reorder(original.length), /position is outside/u);
			await assert.rejects(reorder(0, 'f'.repeat(48)), /job does not exist/u);
			assert.deepEqual(service.events().events, events);
			const claim = await service.claimNext({ projectIdentity: PROJECT, planFingerprint: descriptions[0].planFingerprint }, original[0]);
			assert.ok(claim);
			const claimedEvents = service.events().events;
			await assert.rejects(reorder(1, claim.jobId), /Only an unstarted delivery/u);
			assert.deepEqual(selectOrder.all().map(row => row.job_id), reordered);
			assert.deepEqual(service.events().events, claimedEvents);
			assert.equal(await service.revokeRoot(grant.grantId), true);
			assert.equal(await reorder(64), true);
			assert.deepEqual(selectOrder.all().map(row => row.job_id), original);
			assert.deepEqual(selectPlans.all(), originalPlans);
			const lastEvent = service.events({ limit: 500 }).events.at(-1);
			assert.deepEqual([lastEvent?.type, lastEvent?.jobId, lastEvent?.state], ['reordered', jobId, 'needs-authorization']);
			assert.deepEqual(observation, { selects: 1, orderRows: 1, descriptionRows: 0, descriptionBytes: 0 });

			const last = original.at(-1)!;
			const writes = { statements: 0, changedRows: 0 };
			const run: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['run']> = StatementSync.prototype.run;
			const moveProbe = context.mock.method(StatementSync.prototype, 'run', function (this: StatementSync, ...args: SQLInputValue[]) {
				const result = run.call(this, ...args);
				if (this.sourceSQL.includes('UPDATE delivery_queue SET position')) {
					writes.statements++;
					writes.changedRows += Number(result.changes);
				}
				return result;
			});
			try { assert.equal(await reorder(0, last), true); } finally { moveProbe.mock.restore(); }
			assert.deepEqual(selectOrder.all().map(row => row.job_id), [last, ...original.slice(0, -1)]);
			assert.deepEqual(selectPlans.all(), originalPlans);
			const bulkEvent = service.events({ limit: 500 }).events.at(-1);
			assert.deepEqual([bulkEvent?.type, bulkEvent?.jobId], ['reordered', last]);
			context.diagnostic(`Delivery reorder writes: ${JSON.stringify(writes)}`);
			assert.deepEqual(writes, { statements: 1, changedRows: original.length });

			// An older queue can still be readable when its saved positions contain gaps or ties.
			database.exec('UPDATE delivery_queue SET position = 2 * position + 5');
			database.prepare('UPDATE delivery_queue SET position = 5 WHERE job_id = ?').run(original[0]);
			const sparseOrder = selectOrder.all().map(row => row.job_id);
			const moved = sparseOrder.splice(sparseOrder.indexOf(jobId), 1)[0];
			sparseOrder.splice(1, 0, moved);
			assert.equal(await reorder(1), true);
			assert.deepEqual(selectOrder.all().map(row => row.job_id), sparseOrder);
			assert.deepEqual(database.prepare('SELECT position FROM delivery_queue ORDER BY position').all().map(row => row.position),
				original.map((_, index) => index));
			assert.deepEqual(selectPlans.all(), originalPlans);
		} finally { await registration.dispose(); }
	} finally { await service.close(); }
});
