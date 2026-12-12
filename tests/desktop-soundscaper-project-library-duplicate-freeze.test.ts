/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rename, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createLegacySoundscaperDesktopLibraryFreezeMediaBinding, freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { encodeSoundscaperDesktopProjectLibraryMetadataRow } from '../desktop/soundscaper-project-library-persistence-codecs.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import { createSoundscaperDesktopProjectLibraryTransferBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('native Duplicate reuses the authenticated file for an exact Freeze binding', async context => {
	const fixture = await publishedFixture(context);
	const sourcePath = fixture.bodyPath(fixture.bindingId);
	const probe = join(fixture.paths.libraryRoot, 'duplicate-freeze-link-probe');
	let supportsLink = true;
	try { await link(sourcePath, probe); }
	catch (error) {
		assert.ok(error instanceof Error && 'code' in error && ['EXDEV', 'EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes(String(error.code)));
		supportsLink = false;
	}
	if (supportsLink) await unlink(probe);
	const { duplicate, staged } = await fixture.duplicate();
	assert.equal(duplicate.bodies[0]?.bindingId, fixture.bindingId);
	assert.deepEqual(staged, supportsLink ? fileIdentity(sourcePath) : null);
	assert.deepEqual(await readFile(sourcePath), fixture.bytes);
});

void test('native Duplicate streams a legacy Freeze binding into the canonical destination', async context => {
	const fixture = await publishedFixture(context);
	const legacyId = await installLegacyBinding(fixture);
	assert.equal((await fixture.session.readProjectBundle(fixture.source.project.projectId))?.bodies[0]?.bindingId, legacyId);
	const legacyFile = fixture.bodyPath(legacyId);
	const { duplicate, staged } = await fixture.duplicate();
	assert.equal(duplicate.bodies[0]?.bindingId, fixture.bindingId);
	assert.ok(staged);
	assert.equal(staged.size, fixture.bytes.byteLength);
	assert.notDeepEqual(staged, fileIdentity(legacyFile));
	assert.deepEqual(await readFile(fixture.bodyPath(fixture.bindingId)), fixture.bytes);
	assert.deepEqual(await readFile(legacyFile), fixture.bytes);
});

void test('native Duplicate refuses a mismatched persisted Freeze body path before preparing a copy', async context => {
	const fixture = await publishedFixture(context);
	using database = new DatabaseSync(fixture.paths.databasePath);
	database.prepare('UPDATE managed_bodies SET relative_file = ? WHERE body_id = ?').run('unexpected.scaf', fixture.bindingId);
	await assert.rejects(fixture.duplicate(), /managed body identity changed/u);
	assert.equal(await fixture.session.readProjectBundle('duplicate-freeze-copy'), null);
	assert.equal(database.prepare("SELECT COUNT(*) AS count FROM publication_journal WHERE state = 'prepared'").get()?.count, 0);
});

async function publishedFixture(context: TestContext) {
	const frameCount = 262_144;
	const chunkFrames = 16_384;
	const chunkBytes = 4 + chunkFrames * 4;
	const bytes = Buffer.alloc((frameCount / chunkFrames) * chunkBytes);
	for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
		bytes.writeUInt32LE(chunkFrames, offset);
		bytes.writeFloatLE(0.125, offset + 4);
	}
	const sha256 = hash(bytes);
	const input = createAudioSource({ id: 'input', frameCount, channelCount: 1 });
	const render = createAudioSource({ ...input, id: 'frozen', storageKey: 'frozen-body', chunkFrames, contentSha256: sha256 });
	const clip = createAudioClip({ id: 'clip', sourceId: input.id, durationFrames: frameCount });
	const track = createAudioTrack({ id: 'track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'duplicate-freeze-original', sources: [input, render], clips: [clip],
		tracks: [{ ...track, audioFreeze: { schemaVersion: 1, capturePosition: 'post-insert-pre-strip',
			derivedSourceId: render.id, renderStartFrame: 0, renderFrameCount: frameCount, inputDigestSha256: sha256,
			rackDigestSha256: sha256, automationDigestSha256: sha256, freshnessDigestSha256: sha256 } }],
	});
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-duplicate-freeze-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(root);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const stageRoot = join(paths.libraryRoot, 'stage');
	let duplicating = false;
	let staged: ReturnType<typeof fileIdentity> | null | undefined;
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, onLeaseLost: () => undefined,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-duplicate-freeze' },
		testControl: { leaseTtlMs: 30_000, renewIntervalMs: 10_000, checkpoint(phase: string) {
			if (phase !== 'prepared' || !duplicating) return;
			const file = readdirSync(stageRoot).find(name => name.endsWith('-0001.stage'));
			staged = file ? fileIdentity(join(stageRoot, file)) : null;
		} },
	}).catch(async (error: unknown) => {
		await rm(root, { recursive: true, force: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const publicationId = '1'.repeat(48);
	const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, hash(JSON.stringify(project)));
	const descriptor = bodies[0];
	assert.ok(descriptor);
	assert.equal(descriptor.byteLength, bytes.length);
	const admission = await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies });
	assert.deepEqual(admission.requiredBodyIndexes, [0]);
	await session.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes });
	const source = await session.finishPublication({ publicationId });
	return { paths, session, source, bytes, bindingId: descriptor.bindingId,
		bodyPath: (bindingId: string) => join(paths.managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(bindingId)),
		async duplicate() {
			duplicating = true;
			const duplicate = await session.duplicateProject({
				sourceProjectId: project.id, copyProjectId: 'duplicate-freeze-copy', title: 'Duplicate', timestamp: project.updatedAt,
				duplicateOperationId: '2'.repeat(48), expectedMetadataRevision: source.metadataRevision,
				expectedSource: { projectRevision: source.project.projectRevision, projectSha256: source.project.sha256 },
			});
			assert.equal((await session.readProjectBundle(duplicate.project.projectId))?.project.sha256, duplicate.project.sha256);
			assert.notEqual(staged, undefined, 'Duplicate must reach the prepared checkpoint');
			return { duplicate, staged };
		},
	};
}

async function installLegacyBinding(fixture: Awaited<ReturnType<typeof publishedFixture>>) {
	const { project, bodies } = fixture.source;
	const descriptor = bodies[0];
	assert.ok(descriptor);
	const legacy = createLegacySoundscaperDesktopLibraryFreezeMediaBinding(project.projectId,
		JSON.stringify([descriptor.sourceId, descriptor.storageKey]), project.projectRevision, project.sha256);
	const legacyPath = fixture.bodyPath(legacy.id);
	await mkdir(dirname(legacyPath), { recursive: true });
	await rename(fixture.bodyPath(descriptor.bindingId), legacyPath);
	using database = new DatabaseSync(fixture.paths.databasePath);
	const { row, metadata } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(database);
	const legacyMetadata = encodeSoundscaperDesktopProjectLibraryMetadataRow({
		...metadata, media: [{ ...legacy, byteLength: descriptor.byteLength, sha256: descriptor.sha256 }],
	}, row.publishedAtMs);
	database.exec('BEGIN IMMEDIATE');
	database.prepare(`INSERT INTO managed_bodies SELECT ?, kind, encoding, ?, source_id, storage_key, ?,
		mime_type, byte_length, sha256, ?, state, published_at_ms FROM managed_bodies WHERE body_id = ?`)
		.run(legacy.id, legacy.id, legacy.relativeFile, JSON.stringify({ ...descriptor, bindingId: legacy.id }), descriptor.bindingId);
	database.prepare('UPDATE project_revision_bodies SET body_id = ? WHERE body_id = ?').run(legacy.id, descriptor.bindingId);
	database.prepare('DELETE FROM managed_bodies WHERE body_id = ?').run(descriptor.bindingId);
	database.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1').run(legacyMetadata.json, legacyMetadata.digest);
	database.exec('COMMIT');
	return legacy.id;
}

function fileIdentity(path: string) {
	const { dev, ino, size } = statSync(path);
	return { dev, ino, size };
}

function hash(bytes: string | Buffer) {
	return createHash('sha256').update(bytes).digest('hex');
}
