/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import { rm } from 'node:fs/promises';
import { DatabaseSync, StatementSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { reclaimSoundscaperDesktopProjectLibraryStorage } from '../desktop/soundscaper-project-library-retention.ts';
import { createSoundscaperDesktopProjectLibraryTransferBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('ordinary Freeze saves reuse verified completed body inventories across retention passes', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-retained-inventory-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-retained-inventory' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await main.close(); } finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const pcm = Buffer.alloc(20);
	pcm.writeUInt32LE(4);
	pcm.writeFloatLE(-0, 4);
	pcm.writeFloatLE(0.125, 8);
	const sha = fixtureSha256(pcm);
	const media = Array.from({ length: 32 }, (_, index) => {
		const input = createAudioSource({ id: `input-${index}`, frameCount: 4, channelCount: 1 });
		const render = createAudioSource({ ...input, id: `frozen-${index}`, storageKey: `freeze-body-${index}`, chunkFrames: 4, contentSha256: sha });
		const clip = createAudioClip({ id: `clip-${index}`, sourceId: input.id, durationFrames: 4 });
		const track = createAudioTrack({ id: `track-${index}`, clipIds: [clip.id] });
		return { input, render, clip, track: { ...track, audioFreeze: { schemaVersion: 1, capturePosition: 'post-insert-pre-strip',
			derivedSourceId: render.id, renderStartFrame: 0, renderFrameCount: 4, inputDigestSha256: sha,
			rackDigestSha256: sha, automationDigestSha256: sha, freshnessDigestSha256: sha } } } as const;
	});
	const project = createSoundscaperProject({
		id: 'retained-freeze-history', sources: media.flatMap(({ input, render }) => [input, render]),
		clips: media.map(({ clip }) => clip), tracks: media.map(({ track }) => track),
		sequences: [{ id: 'main-sequence', trackIds: media.map(({ track }) => track.id) }], primarySequenceId: 'main-sequence',
	});
	const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, createHash('sha256').update(JSON.stringify(project)).digest('hex'));
	const saved: Awaited<ReturnType<typeof session.finishPublication>>[] = [];
	const publish = async (revision: number) => {
		const previous = saved.at(-1);
		const current = { ...project, revision, title: `Title ${revision}` };
		const publicationId = revision.toString(16).padStart(48, 'a');
		const admission = await session.beginPublication({
			publicationId, expectedMetadataRevision: previous?.metadataRevision ?? 0, project: current, bodies,
			expectedProject: previous ? { projectRevision: previous.project.projectRevision, projectSha256: previous.project.sha256 } : null,
		});
		assert.deepEqual(admission.requiredBodyIndexes, previous ? [] : bodies.map((_, index) => index));
		for (const bodyIndex of admission.requiredBodyIndexes) await session.writePublicationChunk({ publicationId, bodyIndex, offset: 0, bytes: pcm });
		const bundle = await session.finishPublication({ publicationId });
		assert.equal(bundle.document, JSON.stringify(current));
		saved.push(bundle);
	};
	for (let revision = 0; revision < 6; revision++) await publish(revision);
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	using database = new DatabaseSync(paths.databasePath);
	const inventories = database.prepare("SELECT DISTINCT bodies_json FROM publication_journal WHERE state = 'complete'").all();
	assert.equal(inventories.length, 1);
	const inventory = inventories[0]?.bodies_json;
	assert.ok(typeof inventory === 'string');
	let verifiedBytes = 0;
	const parse = JSON.parse;
	const observe = context.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]): unknown => {
		if (text === inventory && new Error().stack?.includes('retainedPublicationBodyIds')) verifiedBytes += Buffer.byteLength(text);
		return parse(text, reviver) as unknown;
	});
	let warmVerifiedBytes: number;
	try {
		for (let revision = 6; revision < 9; revision++) await publish(revision);
		warmVerifiedBytes = verifiedBytes;
		verifiedBytes = 0;
		const iterate: (this: StatementSync, ...args: SQLInputValue[]) => ReturnType<StatementSync['iterate']> = StatementSync.prototype.iterate;
		let transferredBytes = 0;
		const transfers = context.mock.method(StatementSync.prototype, 'iterate', function (this: StatementSync, ...args: SQLInputValue[]) {
			const rows = iterate.call(this, ...args);
			if (!this.sourceSQL.includes('AS bodiesJson') || !this.sourceSQL.includes("publication_journal WHERE state = 'complete'")) return rows;
			return (function* () {
				for (const row of rows) {
					if (typeof row.bodiesJson === 'string') transferredBytes += Buffer.byteLength(row.bodiesJson);
					yield row;
				}
			})();
		});
		try { assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), { projectFiles: 0, mediaFiles: 0 }); }
		finally { transfers.mock.restore(); }
		assert.equal(verifiedBytes, Buffer.byteLength(inventory), 'the independent SQLite owner verifies its exact completed inventory');
		assert.equal(transferredBytes, Buffer.byteLength(inventory), 'identical history entries transfer one completed body inventory');
	} finally { observe.mock.restore(); }
	assert.deepEqual(await session.readProjectBundle(project.id), saved.at(-1));
	assert.deepEqual(main.readProjectRecoveryCandidates(project.id).map(({ revision }) => revision), [8, 7, 6, 5, 4, 3, 2, 1, 0]);
	const latest = saved.at(-1)!;
	const body = latest.bodies[0]!;
	assert.deepEqual(Buffer.from(await session.readBodyChunk({ projectId: project.id, metadataRevision: latest.metadataRevision,
		projectRevision: latest.project.projectRevision, projectSha256: latest.project.sha256, body, offset: 0, length: pcm.byteLength })), pcm);

	const altered = inventory.replace(`"bodyId":"${body.bindingId}"`, `"bodyId":"f${'0'.repeat(64)}"`);
	assert.notEqual(altered, inventory);
	assert.equal(Buffer.byteLength(altered), Buffer.byteLength(inventory));
	const update = database.prepare("UPDATE publication_journal SET bodies_json = ? WHERE state = 'complete' AND project_revision = 5");
	assert.equal(update.run(altered).changes, 1);
	try {
		await assert.rejects(reclaimSoundscaperDesktopProjectLibraryStorage(database, paths, () => undefined), /retained publication body identity changed/u);
		assert.equal(database.prepare('SELECT COUNT(*) AS count FROM managed_bodies').get()?.count, bodies.length);
	} finally { update.run(inventory); }
	assert.deepEqual(await reclaimSoundscaperDesktopProjectLibraryStorage(database, paths), { projectFiles: 0, mediaFiles: 0 });
	assert.equal(warmVerifiedBytes, 0, 'later saves can reuse the verified exact completed inventory');
});
