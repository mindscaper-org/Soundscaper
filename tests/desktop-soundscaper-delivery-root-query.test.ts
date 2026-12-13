/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import test from 'node:test';

import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { description, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

test('ordinary delivery reuses the destination grant query while reading live grant rows', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-delivery-root-query-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const outputDirectories = [join(root, 'first'), join(root, 'second')];
	await Promise.all(outputDirectories.map(path => mkdir(path)));
	const databasePath = join(root, 'delivery.sqlite');
	const service = await SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'staging')),
		readProjectIdentity: () => description().projectIdentity,
	});
	try {
		const grants = await Promise.all(outputDirectories.map(path => service.authorizeRoot(path)));
		const requests = grants.map(({ grantId }) => deliveryDescription(grantId));
		const first = requests[0]!;
		const warmed = await service.enqueue(first, null, admission(first));
		using database = new DatabaseSync(databasePath);
		const probe = database.prepare('SELECT 1');
		const statements = Object.getPrototypeOf(probe) as StatementSync;
		const prepare = DatabaseSync.prototype.prepare;
		const get = statements.get;
		const isRootRead = (sql: string) => sql.includes('SELECT * FROM delivery_roots WHERE grant_id = ?');
		let preparations = 0;
		let reads = 0;
		const preparation = context.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
			if (isRootRead(sql)) preparations++;
			return prepare.call(this, sql);
		});
		const reading = context.mock.method(statements, 'get', function (this: StatementSync, ...args: Parameters<typeof get>) {
			if (isRootRead(this.sourceSQL)) reads++;
			return get.call(this, ...args);
		});
		try {
			for (let index = 0; index < 6; index++) {
				const destinationIndex = index % outputDirectories.length;
				const request = requests[destinationIndex]!;
				const queued = index === 0 ? warmed : await service.enqueue(request, null, admission(request));
				const current = authority(request);
				const claim = await service.claimNext(current, queued.jobId);
				assert.ok(claim);
				const fileName = `master-${String(index)}.wav`;
				const bytes = Uint8Array.of(index, 2, 3, 4);
				const { writeId } = await service.beginWrite({ claimId: claim.claimId, fileName, size: bytes.byteLength });
				await service.writeChunk({ writeId, offset: 0, bytes });
				await service.finishWrite(writeId);
				const completed = await service.complete({ claimId: claim.claimId,
					report: result(claim.description, bytes.byteLength, undefined, fileName).report,
					currentAuthority: current, revalidateAuthority: () => current });
				assert.equal(completed.state, 'completed');
				assert.deepEqual(new Uint8Array(await readFile(join(outputDirectories[destinationIndex]!, fileName))), bytes);
			}
			assert.equal((await readdir(outputDirectories[0]!)).length, 3);
			assert.equal((await readdir(outputDirectories[1]!)).length, 3);
			assert.ok(reads >= 6 * 4, 'both grants are read at live claim, stage, and publication boundaries');
			assert.equal(preparations, 0, `one warm statement serves ${String(reads)} live grant reads`);
		} finally {
			reading.mock.restore();
			preparation.mock.restore();
		}

		database.prepare('UPDATE delivery_roots SET revoked_at_ms = authorized_at_ms + 1 WHERE grant_id = ?').run(grants[0]!.grantId);
		await assert.rejects(service.enqueue(first, null, admission(first)), /needs authorization/u);
		const second = requests[1]!;
		assert.ok(await service.enqueue(second, null, admission(second)));
		database.prepare('UPDATE delivery_roots SET revoked_at_ms = NULL WHERE grant_id = ?').run(grants[0]!.grantId);
		assert.ok(await service.enqueue(first, null, admission(first)));
	} finally { await service.close(); }
});
