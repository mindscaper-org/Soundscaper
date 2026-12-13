/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { PROJECT } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, completeDelivery, deliveryClaimFixture, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';

test('a native delivery claim reuses its exact verified description from the queue listing', async context => {
	const { service, grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Reviewed programme', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: 'verified 音形 '.repeat(3_072) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const current = authority(description);
	const queued = await service.enqueue(description, null, admission(description));
	assert.equal(service.list({ currentProjectIdentity: PROJECT }).entries.find(entry => entry.jobId === queued.jobId)?.state, 'queued');
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
	const original = database.prepare('SELECT description_json FROM delivery_queue WHERE job_id = ?').get(queued.jobId)?.description_json;
	assert.ok(typeof original === 'string');
	const substituted = original.replace('verified', 'modified');
	assert.notEqual(substituted, original);
	assert.equal(Buffer.byteLength(substituted), Buffer.byteLength(original));
	const replace = database.prepare('UPDATE delivery_queue SET description_json = ? WHERE job_id = ?');
	replace.run(substituted, queued.jobId);
	try { await assert.rejects(service.claimNext(current, queued.jobId), /plan payload and fingerprint disagree/u); }
	finally { replace.run(original, queued.jobId); }
	const stillQueued = database.prepare('SELECT state, attempt FROM delivery_queue WHERE job_id = ?').get(queued.jobId);
	assert.equal(stillQueued?.state, 'queued');
	assert.equal(stillQueued?.attempt, 0);

	const counts = { description: 0, plan: 0 };
	const parse = JSON.parse;
	const observation = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === original) counts.description++;
		if (value === description.planPayload) counts.plan++;
		return parse(value, reviver) as unknown;
	});
	const claimed = await service.claimNext(current, queued.jobId).finally(() => { observation.mock.restore(); });
	assert.ok(claimed);
	assert.equal(claimed.jobId, queued.jobId);
	assert.deepEqual(claimed.description, description);
	assert.deepEqual(claimed.plan, JSON.parse(description.planPayload) as unknown);
	await sealDelivery(service, claimed.claimId);
	replace.run(substituted, queued.jobId);
	try {
		await assert.rejects(completeDelivery(service, claimed), /plan payload and fingerprint disagree/u);
		assert.equal(database.prepare('SELECT state FROM delivery_queue WHERE job_id = ?').get(queued.jobId)?.state, 'running');
		await assert.rejects(readFile(join(outputRoot, 'preflight.wav')), { code: 'ENOENT' });
	} finally { replace.run(original, queued.jobId); }

	const completion = { description: 0, plan: 0 };
	const observeCompletion = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (value === original) completion.description++;
		if (value === description.planPayload) completion.plan++;
		return parse(value, reviver) as unknown;
	});
	const finished = await completeDelivery(service, claimed).finally(() => { observeCompletion.mock.restore(); });
	assert.equal(finished.state, 'completed');
	assert.equal(finished.planFingerprint, description.planFingerprint);
	assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
	context.diagnostic(`Parsed claim bytes: ${String(counts.description * Buffer.byteLength(original) + counts.plan * Buffer.byteLength(description.planPayload))}`);
	assert.deepEqual(counts, { description: 0, plan: 3 });
	context.diagnostic(`Delivery completion parsed ${String(completion.description)} descriptions and ${String(completion.plan)} plans`);
	assert.deepEqual(completion, { description: 0, plan: 4 });
});
