/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SOUNDSCAPER_DELIVERY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-delivery-main-channels.ts';
import { registerSoundscaperDeliveryMainIpc } from '../desktop/soundscaper-delivery-main-ipc.ts';
import type { SoundscaperDeliverySummary } from '../desktop/soundscaper-delivery-service-contract.ts';
import { SoundscaperDeliveryService } from '../desktop/soundscaper-delivery-service.ts';
import { createSoundscaperDeliveryDescriptionV1 } from '../src/common/editor/soundscaper-delivery-contract-v1.ts';
import { createSoundscaperPersistentAudioDeliveryPlanV1 } from '../src/common/editor/soundscaper-persistent-delivery-plan-v1.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { PROJECT, result } from './helpers/soundscaper-delivery-adapter-fixtures.ts';
import { admission, authority } from './helpers/soundscaper-delivery-claim-fixture.ts';
import { createSoundscaperDeliveryFilesystemFixture } from './helpers/soundscaper-delivery-filesystem-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('completed results reuse exact plan authority on Main queue refresh and still refuse mismatches', async context => {
	const root = await allocateTestTempDirectory('soundscaper-delivery-queue-result-');
	const databasePath = join(root, 'delivery.sqlite');
	const output = join(root, 'output');
	let service: SoundscaperDeliveryService | undefined;
	const session: { registration?: ReturnType<typeof registerSoundscaperDeliveryMainIpc> } = {};
	context.after(async () => {
		try { await session.registration?.dispose(); } finally {
			try { await service?.close(); } finally { await rm(root, { force: true, recursive: true }); }
		}
	});
	await mkdir(output);
	const start = () => SoundscaperDeliveryService.start({
		databasePath, filesystem: createSoundscaperDeliveryFilesystemFixture(join(root, 'private')),
		readProjectIdentity: () => PROJECT,
	});
	const publisher = await start();
	service = publisher;
	const grant = await publisher.authorizeRoot(output);
	const descriptions = createFixtureArray(8, (index) => createSoundscaperDeliveryDescriptionV1({
		label: `Master ${index + 1}`, projectIdentity: PROJECT, destinationGrantId: grant.grantId,
		plan: createSoundscaperPersistentAudioDeliveryPlanV1({
			settings: { format: 'wav', programmeNotes: `${index}-${'x'.repeat(32 * 1_024)}` },
			exportPlan: { format: 'wav', sampleRate: 48_000, range: 'project' },
		}),
	}));
	const published = new Map<string, SoundscaperDeliverySummary>();
	const wave = Buffer.from(encodeWav([Float32Array.of(0.5, 0.125), Float32Array.of(-0.5, -0.25)], {
		sampleRate: 48_000, bitDepth: 24, dither: 'none',
	}));
	for (const [index, description] of descriptions.entries()) {
		const job = await publisher.enqueue(description, null, admission(description));
		const currentAuthority = authority(description);
		const claim = await publisher.claimNext(currentAuthority, job.jobId);
		assert.ok(claim);
		const fileName = `master-${index}.wav`;
		const { writeId } = await publisher.beginWrite({ claimId: claim.claimId, fileName, size: wave.byteLength });
		await publisher.writeChunk({ writeId, offset: 0, bytes: wave });
		await publisher.finishWrite(writeId);
		const completed = await publisher.complete({
			claimId: claim.claimId, report: result(description).report,
			currentAuthority, revalidateAuthority: () => currentAuthority,
		});
		assert.equal(completed.state, 'completed');
		published.set(job.jobId, completed);
		assert.deepEqual(await readFile(join(output, fileName)), wave);
	}
	await publisher.close();
	const reader = await start();
	service = reader;
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const owner = {};
	session.registration = registerSoundscaperDeliveryMainIpc({
		handle: (channel, handler) => { handlers.set(channel, handler); },
		removeHandler: channel => { handlers.delete(channel); },
		on: () => undefined, removeListener: () => undefined,
		ownerFor: () => owner, service: reader,
		readProjectAuthority: () => ({ projectIdentity: PROJECT, projectName: 'Album' }),
		dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
		windowFor: () => ({}),
	});
	await handlers.get(CHANNELS.projectIdentity)!(owner, { projectId: PROJECT.projectId });
	const list = async () => await handlers.get(CHANNELS.list)!(owner, { currentProjectIdentity: PROJECT }) as {
		entries: readonly SoundscaperDeliverySummary[];
	};
	const initial = await list();
	assert.deepEqual(initial.entries, [...published.values()]);
	const plans = new Set(descriptions.map(({ planPayload }) => planPayload));
	let parsedPlanBytes = 0;
	const parse = JSON.parse;
	const observation = context.mock.method(JSON, 'parse', (value: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (plans.has(value)) parsedPlanBytes += Buffer.byteLength(value);
		return parse(value, reviver) as unknown;
	});
	try {
		for (let refresh = 0; refresh < 6; refresh++) assert.deepEqual(await list(), initial);
	} finally { observation.mock.restore(); }

	using database = new DatabaseSync(databasePath);
	const first = initial.entries[0]!;
	assert.ok(first.result);
	const exact = JSON.stringify(first.result);
	const update = database.prepare('UPDATE delivery_queue SET result_json = ? WHERE job_id = ?');
	for (const [change, refusal] of [
		[{ projectIdentity: { ...PROJECT, projectSha256: 'b'.repeat(64) } }, /different project identity/u],
		[{ planFingerprint: 'c'.repeat(64) }, /different exact plan/u],
		[{ publication: { ...first.result.publication, fileName: 'master/0.wav' } }, /must not contain a path/u],
	] as const) {
		const altered: string = JSON.stringify({ ...first.result, ...change });
		assert.equal(Buffer.byteLength(altered), Buffer.byteLength(exact));
		update.run(altered, first.jobId);
		await assert.rejects(list, refusal);
	}
	update.run(exact, first.jobId);
	const firstDescription = descriptions[0]!;
	const otherDescription = descriptions[1]!;
	const updateDescription = database.prepare('UPDATE delivery_queue SET description_json = ? WHERE job_id = ?');
	updateDescription.run(JSON.stringify({
		...firstDescription, planPayload: otherDescription.planPayload, planFingerprint: otherDescription.planFingerprint,
	}), first.jobId);
	await assert.rejects(list, /different exact plan/u, 'a valid changed plan cannot retain a previous result');
	updateDescription.run(JSON.stringify(firstDescription), first.jobId);
	assert.deepEqual(await list(), initial);
	assert.equal(parsedPlanBytes, 0, 'completed results must not reparse or rehash their exact verified plans');
});
