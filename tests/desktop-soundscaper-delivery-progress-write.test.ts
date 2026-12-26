/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import { acquireSoundscaperDeliveryWriterLease, initializeSoundscaperDeliveryDatabase } from '../desktop/soundscaper-delivery-database.ts';
import { SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL } from '../desktop/soundscaper-delivery-main-channels.ts';
import { SoundscaperDeliveryQueueRepository } from '../desktop/soundscaper-delivery-queue-repository.ts';
import { registerSoundscaperDeliveryWorkerPort } from '../desktop/soundscaper-delivery-worker-port.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, deliveryClaimFixture, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';

test('ordinary native progress uses one prepared write and keeps the monotonic event journal', async context => {
	let now = 1_000;
	const fixture = await deliveryClaimFixture(context, 0, () => now);
	const description = deliveryDescription(fixture.grantId);
	const currentAuthority = authority(description);
	const owner = {};
	const listeners = new Map<string, (event: unknown, value?: unknown) => void>();
	const registration = registerSoundscaperDeliveryWorkerPort({
		on: (channel, listener) => { listeners.set(channel, listener); },
		removeListener: channel => { listeners.delete(channel); },
		ownerFor: () => owner, service: fixture.service,
		admitCurrentAuthority: () => currentAuthority, completionAuthority: () => currentAuthority,
	});
	const channel = new MessageChannel();
	try {
		const jobId = fixture.jobs[0];
		const claimed = receive(channel.port2);
		listeners.get(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL)!({ ports: [channel.port1] }, { jobId, currentAuthority });
		assert.equal((await claimed).type, 'claimed');
		const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
		const packets = 64;
		let sequence = 0;
		try {
			for (let index = 1; index <= packets; index++) {
				assert.equal(await request(channel.port2, sequence++, 'progress', { progress: index / packets }), true);
			}
		} finally { prepare.mock.restore(); }
		const queries = prepare.mock.calls.map(({ arguments: [sql] }) => String(sql).replace(/\s+/gu, ' ').trim());
		const reads = queries.filter(sql => sql.startsWith('SELECT progress FROM delivery_queue'));
		const writes = queries.filter(sql => sql.startsWith('UPDATE delivery_queue SET progress = ?'));
		const eventsBefore = fixture.service.events();
		assert.equal(eventsBefore.events.filter(event => event.type === 'progress' && event.jobId === jobId).length, packets);
		const unchanged = fixture.service.list({ currentProjectIdentity: description.projectIdentity }).entries[0];
		assert.equal(unchanged?.progress, 1);
		const backward = await request(channel.port2, sequence++, 'progress', { progress: 0.5 }, false) as Record<string, unknown>;
		assert.equal(backward.errorCode, 'operation-refused');
		assert.deepEqual(fixture.service.events(), eventsBefore, 'a backward counter never appends an event');
		assert.deepEqual(fixture.service.list({ currentProjectIdentity: description.projectIdentity }).entries[0], unchanged);
		using database = new DatabaseSync(join(dirname(fixture.outputRoot), 'delivery.sqlite'), { readOnly: true });
		const selectProgress = database.prepare('SELECT progress, updated_at_ms FROM delivery_queue WHERE job_id = ?');
		const savedProgress = selectProgress.get(jobId);
		now += 500;
		for (let index = 0; index < 32; index++) {
			assert.equal(await request(channel.port2, sequence++, 'progress', { progress: 1 }), true);
		}
		assert.deepEqual(fixture.service.events(), eventsBefore, 'repeated progress does not consume any event sequence numbers');
		assert.deepEqual(selectProgress.get(jobId), savedProgress, 'repeated progress leaves the saved queue row intact');

		const wave = Buffer.from(encodeWav([Float32Array.of(0.5, 0.125), Float32Array.of(-0.5, -0.25)], {
			sampleRate: 48_000, bitDepth: 24, dither: 'none',
		}));
		const fileName = 'progress.wav';
		const { writeId } = await request(channel.port2, sequence++, 'write-begin', { fileName, size: wave.byteLength }) as { writeId: string };
		assert.deepEqual(await request(channel.port2, sequence++, 'write-chunk', { writeId, offset: 0, bytes: wave }), { nextOffset: wave.byteLength });
		assert.deepEqual(await request(channel.port2, sequence++, 'write-finish', { writeId }), { byteLength: wave.byteLength });
		const completed = await request(channel.port2, sequence++, 'complete', { report: result(description).report }) as { state: string };
		assert.equal(completed.state, 'completed');
		assert.deepEqual(await readFile(join(fixture.outputRoot, fileName)), wave);
		assert.deepEqual({ reads: reads.length, writes: writes.length }, { reads: 0, writes: 1 });
	} finally {
		channel.port2.close();
		await registration.dispose();
	}
});

test('native write admission, abort and sealing read their live authority without loading the plan', async context => {
	const { service, grantId, outputRoot } = await deliveryClaimFixture(context, 0);
	const description = createSoundscaperDeliveryDescriptionV1({
		label: 'Programme mix', projectIdentity: PROJECT, destinationGrantId: grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: '卓 音 '.repeat(7_168) },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	});
	const queued = await service.enqueue(description, null, admission(description));
	const current = authority(description);
	const claim = await service.claimNext(current, queued.jobId);
	assert.ok(claim);
	const wave = Buffer.from(encodeWav([Float32Array.of(0.5, 0.125), Float32Array.of(-0.5, -0.25)], {
		sampleRate: 48_000, bitDepth: 24, dither: 'none',
	}));
	const fileName = 'sealed-programme.wav';
	const abandoned = await service.beginWrite({ claimId: claim.claimId, fileName: 'aborted-programme.wav', size: wave.byteLength });
	await service.writeChunk({ writeId: abandoned.writeId, offset: 0, bytes: wave });
	const get = StatementSync.prototype.get;
	const observed = { abort: { reads: 0, descriptionBytes: 0 }, begin: { reads: 0, descriptionBytes: 0 }, seal: { reads: 0, descriptionBytes: 0 } };
	let phase: keyof typeof observed | null = 'abort';
	const observe = context.mock.method(StatementSync.prototype, 'get', function (this: StatementSync, ...args: Parameters<typeof get>) {
		const row = get.call(this, ...args);
		const query = phase === 'abort' ? 'FROM delivery_queue WHERE job_id = ?' : "claim_id = ? AND state = 'running'";
		if (phase && this.sourceSQL.includes(query)) {
			const phaseReads = observed[phase];
			phaseReads.reads++;
			if (typeof row?.description_json === 'string') phaseReads.descriptionBytes += Buffer.byteLength(row.description_json);
		}
		return row;
	});
	try {
		await service.abortWrite(abandoned.writeId);
		phase = 'begin';
		const { writeId } = await service.beginWrite({ claimId: claim.claimId, fileName, size: wave.byteLength });
		phase = null;
		await service.writeChunk({ writeId, offset: 0, bytes: wave });
		phase = 'seal';
		assert.deepEqual(await service.finishWrite(writeId), { byteLength: wave.byteLength });
	} finally { observe.mock.restore(); }
	const reported = result(description, wave.byteLength, undefined, fileName).report;
	assert.equal((await service.complete({ claimId: claim.claimId, report: reported,
		currentAuthority: current, revalidateAuthority: () => current })).state, 'completed');
	assert.deepEqual(await readFile(join(outputRoot, fileName)), wave);
	assert.deepEqual(await readdir(outputRoot), [fileName]);
	assert.equal(service.events().events.filter(({ type, jobId }) => type === 'write-cleared' && jobId === queued.jobId).length, 1);
	assert.deepEqual(observed, { abort: { reads: 1, descriptionBytes: 0 }, begin: { reads: 4, descriptionBytes: 0 }, seal: { reads: 2, descriptionBytes: 0 } });
});

test('delivery progress still reports a missing job without appending an event', () => {
	using database = new DatabaseSync(':memory:');
	initializeSoundscaperDeliveryDatabase(database);
	const lease = acquireSoundscaperDeliveryWriterLease(database, {
		leaseId: 'missing-job-lease', instanceId: 'missing-job-instance', processId: process.pid, nowMs: 1_000,
	});
	const repository = new SoundscaperDeliveryQueueRepository(database, () => lease, () => 1_000);
	assert.throws(() => repository.progress('a'.repeat(48), 0.5), /job does not exist/u);
	assert.deepEqual(repository.events(0, 100), { rows: [], hasMore: false });
});

test('delivery progress only prunes the journal beyond its retention limit', async context => {
	const { service, jobs, claim, outputRoot } = await deliveryClaimFixture(context, 0);
	const active = await claim(jobs[0]);
	assert.ok(active);
	const { nextSequence: initial } = service.events();
	using database = new DatabaseSync(join(dirname(outputRoot), 'delivery.sqlite'));
	database.prepare(`
		WITH RECURSIVE historical(sequence) AS (
			SELECT ? + 1 UNION ALL SELECT sequence + 1 FROM historical WHERE sequence < 9998
		)
		INSERT INTO delivery_events (sequence, event_json, created_at_ms)
		SELECT sequence, '{"type":"progress","jobId":null,"state":"running"}', sequence FROM historical
	`).run(initial);
	database.prepare('UPDATE delivery_queue_state SET event_sequence = 9998 WHERE singleton = 1').run();
	const boundaries: SQLInputValue[] = [];
	const run: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['run']> = StatementSync.prototype.run;
	const observe = context.mock.method(StatementSync.prototype, 'run', function (this: StatementSync, ...args: SQLInputValue[]) {
		if (this.sourceSQL === 'DELETE FROM delivery_events WHERE sequence <= ?') boundaries.push(args[0]!);
		return run.call(this, ...args);
	});
	try {
		for (const progress of [0.125, 0.25, 0.5, 0.75]) service.updateProgress(active.claimId, progress);
	} finally { observe.mock.restore(); }
	const retained = database.prepare('SELECT MIN(sequence) AS first, MAX(sequence) AS last, COUNT(*) AS count FROM delivery_events').get();
	assert.deepEqual({ ...retained }, { first: 3, last: 10_002, count: 10_000 });
	const events = service.events({ afterSequence: 10_000 });
	assert.deepEqual(events.events.map(({ sequence, type, jobId }) => [sequence, type, jobId]), [
		[10_001, 'progress', active.jobId], [10_002, 'progress', active.jobId],
	]);
	assert.equal(events.nextSequence, 10_002);
	assert.deepEqual(boundaries, [1, 2]);
});

async function request(port: MessagePort, sequence: number, operation: string, payload: unknown, ok = true): Promise<unknown> {
	const reply = receive(port);
	port.postMessage({ protocolVersion: 1, type: 'request', sequence, operation, payload });
	const response = await reply;
	assert.equal(response.type, 'response');
	assert.equal(response.sequence, sequence);
	assert.equal(response.ok, ok);
	return ok ? response.value : response;
}

function receive(port: MessagePort): Promise<Record<string, unknown>> {
	return new Promise(resolve => port.once('message', (value: Record<string, unknown>) => resolve(value)));
}
