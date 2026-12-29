/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryWorkerPort } from '../desktop/soundscaper-delivery-worker-port.ts';
import { waitFor } from './helpers/async-test-control.ts';
import { description, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { deliveryClaimFixture } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('native private-port settlement admits the full report envelope once', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const [completedJob, failedJob] = fixture.jobs;
	const { projectIdentity, planFingerprint } = fixture.service.list().entries[0]!;
	const current = { projectIdentity, planFingerprint };
	const owner = {};
	const listeners = new Map<string, (event: unknown, value?: unknown) => void>();
	const registration = registerSoundscaperDeliveryWorkerPort({
		on: (key, listener) => { listeners.set(key, listener); },
		removeListener: key => { listeners.delete(key); },
		ownerFor: () => owner, service: fixture.service,
		admitCurrentAuthority: () => current, completionAuthority: () => current,
	});
	const ports: MessagePort[] = [];
	const emptyReport = result(description()).report;
	const claim = async (jobId: string) => {
		const channel = new MessageChannel();
		ports.push(channel.port2);
		listeners.get(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL)!({ ports: [channel.port1] }, { jobId, currentAuthority: current });
		assert.equal((await receive(channel.port2)).type, 'claimed');
		return channel.port2;
	};
	try {
		for (const data of [{ path: '/private/archive.wav' }, { notes: 'x'.repeat(1_024 * 1_024) }]) {
			const port = await claim(failedJob);
			const report = { ...emptyReport, items: [{ code: 'diagnostic', severity: 'info', disposition: 'converted', scope: {}, data }],
				counts: { preserved: 0, converted: 1, missing: 0, omitted: 0 } };
			port.postMessage(message(0, 'fail', { failureCode: 'encode-failed', report }));
			assert.equal((await receive(port)).type, 'closed');
			await waitFor(() => fixture.service.list({ currentProjectIdentity: current.projectIdentity }).entries[1]?.state === 'queued',
				'the refused worker to release its delivery claim');
		}
		const completionPort = await claim(completedJob);
		const audio = Uint8Array.of(1, 2, 3, 4);
		const { writeId } = await request(completionPort, 0, 'write-begin', { fileName: 'master.wav', size: audio.byteLength }) as { writeId: string };
		await request(completionPort, 1, 'write-chunk', { writeId, offset: 0, bytes: audio });
		await request(completionPort, 2, 'write-finish', { writeId });
		const report = {
			...emptyReport,
			items: createFixtureArray(320, (index) => ({
				code: 'converted-source', severity: 'info', disposition: 'converted', scope: { index },
				data: { notes: 'Dialogue was resampled to the delivery clock before rendering the final programme.' },
			})),
			counts: { preserved: 0, converted: 320, missing: 0, omitted: 0 },
		};
		const completionPayload = { report };
		const failurePayload = { failureCode: 'encode-failed', report };
		const encodedReport = JSON.stringify(report);
		const envelopes = new Set([JSON.stringify(message(3, 'complete', completionPayload)), JSON.stringify(message(1, 'fail', failurePayload))]);
		const observed = { envelopeEncodings: 0, standaloneReportEncodings: 0, standaloneReportBytes: 0 };
		const encode = TextEncoder.prototype.encode;
		const probe = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, value?: string) {
			const bytes = encode.call(this, value);
			if (value !== undefined && envelopes.has(value)) observed.envelopeEncodings++;
			if (value === encodedReport) { observed.standaloneReportEncodings++; observed.standaloneReportBytes += bytes.byteLength; }
			return bytes;
		});
		const serialized = context.mock.method(JSON, 'stringify');
		try {
			const completion = await request(completionPort, 3, 'complete', completionPayload) as { state: string; report: unknown };
			assert.equal(completion.state, 'completed');
			assert.deepEqual(completion.report, report);
			const failurePort = await claim(failedJob);
			failurePort.postMessage(message(0, 'fail', { ...failurePayload, report: { ...report, counts: { ...report.counts, converted: 319 } } }));
			assert.deepEqual(await receive(failurePort), {
				protocolVersion: 1, type: 'response', sequence: 0, ok: false, errorCode: 'operation-refused',
			});
			assert.equal(await request(failurePort, 1, 'fail', failurePayload), true);
		} finally { serialized.mock.restore(); probe.mock.restore(); }
		assert.deepEqual(new Uint8Array(await readFile(join(fixture.outputRoot, 'master.wav'))), audio);
		const entries = fixture.service.list({ currentProjectIdentity: current.projectIdentity }).entries;
		assert.deepEqual(entries[0]?.reportHistory, [{ attempt: 1, outcome: 'completed', failureCode: null, report }]);
		assert.deepEqual(entries[1]?.reportHistory, [{ attempt: 3, outcome: 'failed', failureCode: 'encode-failed', report }]);
		assert.deepEqual(observed, { envelopeEncodings: 2, standaloneReportEncodings: 0, standaloneReportBytes: 0 });
		using database = new DatabaseSync(join(fixture.outputRoot, '..', 'delivery.sqlite'));
		const storedReport = database.prepare(`
			SELECT queue.report_json AS latest, history.report_json AS attempt
			FROM delivery_queue AS queue JOIN delivery_attempt_reports AS history ON history.job_id = queue.job_id
			WHERE queue.job_id = ?
		`);
		for (const job of [completedJob, failedJob]) {
			assert.deepEqual(storedReport.all(job).map(({ latest, attempt }) => [latest, attempt]), [[encodedReport, encodedReport]]);
		}
		const reportSerializations = serialized.mock.calls.filter(({ result }) => result === encodedReport).length;
		context.diagnostic(`${String(reportSerializations)} standalone serializations of the ${String(Buffer.byteLength(encodedReport))}-byte persisted report`);
		assert.equal(reportSerializations, 2);
	} finally {
		for (const port of ports) port.close();
		await registration.dispose();
	}
});

function message(sequence: number, operation: string, payload: unknown) {
	return { protocolVersion: 1, type: 'request', sequence, operation, payload };
}

async function request(port: MessagePort, sequence: number, operation: string, payload: unknown): Promise<unknown> {
	port.postMessage(message(sequence, operation, payload));
	const response = await receive(port);
	assert.equal(response.type, 'response');
	assert.equal(response.sequence, sequence);
	assert.equal(response.ok, true, String(response.errorCode));
	return response.value;
}

function receive(port: MessagePort): Promise<Record<string, unknown>> {
	return new Promise(resolve => port.once('message', (value: unknown) => resolve(value as Record<string, unknown>)));
}
