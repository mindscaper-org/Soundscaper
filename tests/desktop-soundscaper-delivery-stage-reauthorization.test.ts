/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { observeSoundscaperDeliveryRoot } from '../desktop/soundscaper-delivery-root.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { deferred } from './helpers/async-test-control.ts';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';

test('native staging rechecks a destination reauthorized after an older failed observation', { timeout: 10_000 }, async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-stage-reauthorization-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const output = join(root, 'output');
	const detached = join(root, 'detached');
	const staging = join(root, 'staging');
	await mkdir(output);
	const missing = deferred<unknown>();
	const release = deferred<void>();
	let holdMissing = false;
	let observations = 0;
	const service = await SoundscaperDeliveryService.start({
		databasePath: join(root, 'delivery.sqlite'), filesystem: createSoundscaperDeliveryFilesystemFixture(staging),
		readProjectIdentity: () => PROJECT,
		async observeRoot(path) {
			observations++;
			const held = holdMissing;
			holdMissing = false;
			try { return await observeSoundscaperDeliveryRoot(path); }
			catch (error) {
				if (held) { missing.resolve(error); await release.promise; }
				throw error;
			}
		},
	});
	try {
		const { grantId } = await service.authorizeRoot(output);
		const description = deliveryDescription(grantId);
		const current = authority(description);
		const queued = await service.enqueue(description, null, admission(description));
		const claim = await service.claimNext(current, queued.jobId);
		assert.ok(claim);
		const before = observations;
		await rename(output, detached);
		holdMissing = true;
		const fileName = 'master.wav';
		const bytes = Uint8Array.of(1, 2, 3, 4);
		const beginning = service.beginWrite({ claimId: claim.claimId, fileName, size: bytes.byteLength })
			.then(write => ({ write }), (error: unknown) => ({ error }));
		try {
			const failure = await Promise.race([missing.promise, beginning.then(() => assert.fail('the old directory observation did not pause'))]);
			assert.ok(failure instanceof Error && 'code' in failure);
			assert.equal(failure.code, 'ENOENT');
			await rename(detached, output);
			assert.deepEqual(await service.reauthorizeRoot(grantId, output), { grantId });
		} finally { release.resolve(); }
		const opened = await beginning;
		assert.equal(service.list({ currentProjectIdentity: PROJECT }).entries[0]?.state, 'running');
		assert.ok('write' in opened);
		assert.equal(observations - before, 3, 'one failed observation, one reauthorization, one fresh observation');
		await service.writeChunk({ writeId: opened.write.writeId, offset: 0, bytes });
		await service.finishWrite(opened.write.writeId);
		const completed = await service.complete({ claimId: claim.claimId,
			report: result(description, bytes.byteLength, undefined, fileName).report,
			currentAuthority: current, revalidateAuthority: () => current });
		assert.equal(completed.state, 'completed');
		assert.deepEqual(new Uint8Array(await readFile(join(output, fileName))), bytes);
		assert.deepEqual(await readdir(staging), []);

		const other = await service.enqueue(description, null, admission(description));
		const currentClaim = await service.claimNext(current, other.jobId);
		assert.ok(currentClaim);
		await rename(output, detached);
		try {
			await assert.rejects(service.beginWrite({ claimId: currentClaim.claimId, fileName: 'missing.wav', size: 4 }), /needs authorization/u);
			assert.equal(service.list({ currentProjectIdentity: PROJECT }).entries.find(({ jobId }) => jobId === other.jobId)?.state,
				'needs-authorization');
			assert.deepEqual(await readdir(staging), []);
		} finally { await rename(detached, output); }
	} finally { await service.close(); }
});
