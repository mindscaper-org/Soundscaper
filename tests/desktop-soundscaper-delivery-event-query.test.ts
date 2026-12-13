/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';

import { completeDelivery, deliveryClaimFixture, sealDelivery } from './helpers/soundscaper-delivery-claim-fixture.ts';

test('native Delivery Queue polling reuses its event query and observes live cursor pages', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { service, jobs: [jobId], outputRoot } = fixture;
	const expectedReads: SQLInputValue[][] = [];
	const observedReads: SQLInputValue[][] = [];
	const query = /FROM delivery_events\s+WHERE sequence > \? ORDER BY sequence LIMIT \?/u;
	const prepare = context.mock.method(DatabaseSync.prototype, 'prepare');
	const all: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['all']> = StatementSync.prototype.all;
	const select = context.mock.method(StatementSync.prototype, 'all', function (this: StatementSync, ...args: SQLInputValue[]) {
		if (query.test(this.sourceSQL)) observedReads.push(args);
		return all.call(this, ...args);
	});
	const poll = (afterSequence: number, limit: number) => {
		expectedReads.push([afterSequence, limit + 1]);
		return service.events({ afterSequence, limit });
	};
	try {
		const first = poll(0, 2);
		assert.deepEqual(first.events.map(event => event.type), ['root-authorized', 'batch-enqueued']);
		assert.equal(first.hasMore, true);
		const tail = poll(first.nextSequence, 2);
		assert.deepEqual(tail.events.map(event => event.type), ['batch-enqueued']);
		assert.equal(tail.hasMore, false);
		let cursor = tail.nextSequence;
		service.pause();
		service.resume();
		const paused = poll(cursor, 1);
		assert.equal(paused.events[0]?.type, 'paused');
		assert.equal(paused.hasMore, true);
		const resumed = poll(paused.nextSequence, 1);
		assert.equal(resumed.events[0]?.type, 'resumed');
		assert.equal(resumed.hasMore, false);
		cursor = resumed.nextSequence;

		const running = await fixture.claim(jobId);
		assert.ok(running);
		const started = poll(cursor, 1);
		assert.deepEqual(started.events.map(event => [event.type, event.jobId, event.state]), [['claimed', jobId, 'running']]);
		cursor = started.nextSequence;
		for (let update = 1; update <= 16; update++) {
			assert.deepEqual(poll(cursor, 250), { events: [], nextSequence: cursor, hasMore: false });
			service.updateProgress(running.claimId, update / 32);
			const progress = poll(cursor, 250);
			assert.equal(progress.hasMore, false);
			assert.equal(progress.nextSequence, cursor + 1);
			assert.deepEqual(progress.events.map(event => [event.type, event.jobId, event.state]), [['progress', jobId, 'running']]);
			cursor = progress.nextSequence;
		}
		await sealDelivery(service, running.claimId);
		assert.equal((await completeDelivery(service, running)).state, 'completed');
		const staging = poll(cursor, 4);
		assert.deepEqual(staging.events.map(event => event.type), ['write-prepared', 'write-authenticated', 'write-sealed', 'publication-prepared']);
		assert.equal(staging.hasMore, true);
		const terminal = poll(staging.nextSequence, 4);
		assert.deepEqual(terminal.events.map(event => [event.type, event.jobId, event.state]), [
			['publication-linked', jobId, 'running'], ['completed', jobId, 'completed'],
		]);
		assert.equal(terminal.hasMore, false);
		assert.deepEqual(poll(terminal.nextSequence, 250), { events: [], nextSequence: terminal.nextSequence, hasMore: false });
		assert.deepEqual(new Uint8Array(await readFile(join(outputRoot, 'preflight.wav'))), Uint8Array.of(1, 2, 3, 4));
	} finally {
		select.mock.restore();
		prepare.mock.restore();
	}
	assert.deepEqual(observedReads, expectedReads);
	assert.equal(prepare.mock.calls.filter(({ arguments: [sql] }) => query.test(String(sql))).length, 1);
});

test('native Delivery Queue keeps a valid event page readable before a damaged later row', async context => {
	const { service, outputRoot } = await deliveryClaimFixture(context, 0);
	const original = service.events({ limit: 3 });
	const [, second, lookahead] = original.events;
	assert.ok(second && lookahead);
	using database = new DatabaseSync(join(outputRoot, '..', 'delivery.sqlite'));
	const read = database.prepare('SELECT event_json FROM delivery_events WHERE sequence = ?');
	const text = read.get(lookahead.sequence)?.event_json;
	assert.ok(typeof text === 'string');
	const write = database.prepare('UPDATE delivery_events SET event_json = ? WHERE sequence = ?');
	write.run('{"type":', lookahead.sequence);
	try {
		const parse = context.mock.method(JSON, 'parse');
		let page: ReturnType<typeof service.events>;
		try { page = service.events({ limit: 2 }); }
		finally { parse.mock.restore(); }
		assert.deepEqual(page, { events: original.events.slice(0, 2), nextSequence: second.sequence, hasMore: true });
		context.diagnostic(`${String(parse.mock.callCount())} decoded events for a two-event page with a later row`);
		assert.equal(parse.mock.callCount(), 2);
		assert.throws(() => service.events({ afterSequence: page.nextSequence, limit: 2 }), SyntaxError);
	} finally { write.run(text, lookahead.sequence); }

	assert.deepEqual(service.events({ afterSequence: second.sequence, limit: 2 }),
		{ events: [lookahead], nextSequence: lookahead.sequence, hasMore: false });
});
