/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

test('ordinary publication checks the live stage claim without loading its delivery plan', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-publication-claim-query-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const output = join(root, 'output');
	await mkdir(output);
	const databasePath = join(root, 'delivery.sqlite');
	const service = await SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'staging')),
		readProjectIdentity: () => PROJECT,
	});
	try {
		const { grantId } = await service.authorizeRoot(output);
		const description = createSoundscaperDeliveryDescriptionV1({
			label: 'Exact stereo master', projectIdentity: PROJECT, destinationGrantId: grantId,
			plan: createSoundscaperPersistentAudioDeliveryPlanV1({
				settings: { format: 'wav', programmeNotes: '音形'.repeat(8_192) },
				exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
			}),
		});
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const current = authority(description);
		const seal = async (fileName: string) => {
			const queued = await service.enqueue(description, null, admission(description));
			const claim = await service.claimNext(current, queued.jobId);
			assert.ok(claim);
			const { writeId } = await service.beginWrite({ claimId: claim.claimId, fileName, size: bytes.byteLength });
			await service.writeChunk({ writeId, offset: 0, bytes });
			await service.finishWrite(writeId);
			return claim;
		};
		const claim = await seal('master.wav');
		using database = new DatabaseSync(databasePath);
		const statements = Object.getPrototypeOf(database.prepare('SELECT 1')) as StatementSync;
		const get = statements.get;
		let claimChecks = 0;
		let descriptionBytes = 0;
		const observation = context.mock.method(statements, 'get', function(this: StatementSync, ...args: Parameters<typeof get>) {
			const row = get.call(this, ...args);
			if (this.sourceSQL.includes('FROM delivery_queue WHERE job_id = ?') && new Error().stack?.includes('#assertActiveClaim')) {
				claimChecks++;
				if (typeof row?.description_json === 'string') descriptionBytes += Buffer.byteLength(row.description_json);
			}
			return row;
		});
		const completed = await service.complete({ claimId: claim.claimId, report: result(description).report,
			currentAuthority: current, revalidateAuthority: () => current }).finally(() => { observation.mock.restore(); });
		assert.equal(completed.state, 'completed');
		assert.deepEqual(new Uint8Array(await readFile(join(output, 'master.wav'))), bytes);
		assert.equal(claimChecks, 4);
		assert.equal(descriptionBytes, 0, 'exact stage ownership checks do not transfer description JSON');

		const replaced = await seal('refused.wav');
		const select = database.prepare('SELECT staging_recovery_token FROM delivery_queue WHERE job_id = ?');
		const original = select.get(replaced.jobId)?.staging_recovery_token;
		assert.ok(typeof original === 'string');
		const change = database.prepare('UPDATE delivery_queue SET staging_recovery_token = ? WHERE job_id = ?');
		try {
			await assert.rejects(service.complete({ claimId: replaced.claimId, report: result(description, 4, undefined, 'refused.wav').report,
				currentAuthority: current, revalidateAuthority: () => {
					change.run(`${original}-changed`, replaced.jobId);
					return current;
				} }), /claim changed before publication/u);
			assert.deepEqual(await readdir(output), ['master.wav']);
			assert.equal(database.prepare('SELECT phase FROM delivery_publication_journal WHERE job_id = ?').get(replaced.jobId)?.phase,
				'prepared');
		} finally { change.run(original, replaced.jobId); }
	} finally { await service.close(); }
});
