/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MessageChannel, type MessagePort } from 'node:worker_threads';
import test from 'node:test';

import { SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryWorkerPort } from '../desktop/soundscaper-delivery-worker-port.ts';
import { canonicalPersistentJsonRecord } from '../src/common/editor/controller/export/internal/delivery/persistent-audio-delivery-execution.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { createCurrentAudioEditorProject } from '../src/common/editor/project-current.ts';
import { createSoundscaperDeliveryDescriptionV1, fingerprintSoundscaperDeliveryPlanV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority, deliveryClaimFixture, deliveryDescription } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('ordinary desktop delivery claims the authenticated persistent plan without revalidating its description for parsing', async context => {
	const fixture = await deliveryClaimFixture(context, 0);
	const { projectIdentity } = deliveryDescription(fixture.grantId);
	const cueCount = 128;
	const frameCount = cueCount * 48_000;
	const project = createCurrentAudioEditorProject({
		id: projectIdentity.projectId, sampleRate: 48_000,
		sources: [{ id: 'programme', storageKey: 'programme', frameCount, channelCount: 2, sampleRate: 48_000 }],
		clips: [{ id: 'programme-clip', sourceId: 'programme', durationFrames: frameCount }],
		tracks: [
			{ id: 'audio', type: 'audio', clipIds: ['programme-clip'] },
			{ id: 'labels', type: 'label', labels: createFixtureArray(cueCount, (index) => ({
				id: `cue-${String(index)}`, startFrame: index * 48_000, endFrame: index * 48_000,
				title: `Chapter ${String(index)} — ${'field recordings and spoken notes '.repeat(5)}`,
			})) },
		],
	});
	const settings = { format: 'wav', range: 'project', embedChapters: true, embeddedChapterTrack: 'label:labels' };
	const exportPlan = createExportPlan(project, settings);
	assert.equal(exportPlan.markers.length, cueCount);
	const plan = createSoundscaperPersistentAudioDeliveryPlanV1({
		settings: canonicalPersistentJsonRecord(settings, 'settings'), exportPlan: canonicalPersistentJsonRecord(exportPlan, 'export'),
	});
	const description = createSoundscaperDeliveryDescriptionV1({ label: 'Programme', projectIdentity, plan, destinationGrantId: fixture.grantId });
	const queued = await fixture.service.enqueue(description, null, admission(description));
	const malformed = await fixture.service.enqueue(description, null, admission(description));
	const current = authority(description);
	const owner = {};
	const listeners = new Map<string, (event: unknown, value?: unknown) => void>();
	const registration = registerSoundscaperDeliveryWorkerPort({
		on: (key, listener) => { listeners.set(key, listener); },
		removeListener: key => { listeners.delete(key); },
		ownerFor: () => owner, service: fixture.service,
		admitCurrentAuthority: () => current, completionAuthority: () => current,
	});
	const channels = [new MessageChannel(), new MessageChannel()] as const;
	const open = (channel: MessageChannel, jobId: string) => {
		listeners.get(SOUNDSCAPER_DELIVERY_WORKER_PORT_CHANNEL)!({ ports: [channel.port1] }, { jobId, currentAuthority: current });
		return receive(channel.port2);
	};
	try {
		const parse = JSON.parse;
		let planParses = 0;
		let planBytes = 0;
		const observed = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
			if (value === description.planPayload) { planParses++; planBytes += Buffer.byteLength(value); }
			return parse(value, reviver) as unknown;
		});
		const claimed = await open(channels[0], queued.jobId).finally(() => { observed.mock.restore(); });
		assert.equal(claimed.type, 'claimed');
		const receipt = claimed.claim as { jobId: string; description: unknown; plan: unknown };
		assert.equal(receipt.jobId, queued.jobId);
		assert.deepEqual(receipt.description, description);
		assert.deepEqual(receipt.plan, plan);
		const fingerprint = fingerprintSoundscaperDeliveryPlanV1(receipt.plan);
		assert.equal(fingerprint.sha256, description.planFingerprint);
		assert.ok(fingerprint.canonical === description.planPayload);
		const port = channels[0].port2;
		const fileName = 'programme.wav';
		const audio = new Uint8Array(encodeWav([Float32Array.of(0.5, 0.125), Float32Array.of(-0.5, -0.25)], {
			sampleRate: 48_000, bitDepth: 24, dither: 'none',
		}));
		const { writeId } = await request(port, 0, 'write-begin', { fileName, size: audio.byteLength }) as { writeId: string };
		await request(port, 1, 'write-chunk', { writeId, offset: 0, bytes: audio });
		await request(port, 2, 'write-finish', { writeId });
		const completion = await request(port, 3, 'complete', { report: result(description).report }) as { state: string };
		assert.equal(completion.state, 'completed');
		assert.deepEqual(new Uint8Array(await readFile(join(fixture.outputRoot, fileName))), audio);

		using database = new DatabaseSync(join(fixture.outputRoot, '..', 'delivery.sqlite'));
		const changedPlan = description.planPayload.replace('Chapter 0', 'Chapter X');
		assert.notEqual(changedPlan, description.planPayload);
		assert.equal(Buffer.byteLength(changedPlan), Buffer.byteLength(description.planPayload));
		database.prepare('UPDATE delivery_queue SET description_json = ? WHERE job_id = ?')
			.run(JSON.stringify({ ...description, planPayload: changedPlan }), malformed.jobId);
		assert.deepEqual(await open(channels[1], malformed.jobId), { protocolVersion: 1, type: 'closed', code: 'claim-refused' });
		const row = database.prepare('SELECT state, claim_id FROM delivery_queue WHERE job_id = ?').get(malformed.jobId);
		assert.deepEqual({ ...row }, { state: 'queued', claim_id: null });
		assert.deepEqual({ planParses, planBytes }, { planParses: 5, planBytes: 5 * Buffer.byteLength(description.planPayload) });
	} finally {
		for (const channel of channels) channel.port2.close();
		await registration.dispose();
	}
});

async function request(port: MessagePort, sequence: number, operation: string, payload: unknown): Promise<unknown> {
	port.postMessage({ protocolVersion: 1, type: 'request', sequence, operation, payload });
	const response = await receive(port);
	assert.equal(response.type, 'response');
	assert.equal(response.sequence, sequence);
	assert.equal(response.ok, true, String(response.errorCode));
	return response.value;
}

function receive(port: MessagePort): Promise<Record<string, unknown>> {
	return new Promise(resolve => port.once('message', (value: unknown) => resolve(value as Record<string, unknown>)));
}
