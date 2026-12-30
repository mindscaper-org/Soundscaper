/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import filesystem, { readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryTransferBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('a replaced native reclaimer preserves a Freeze file republished by the new writer', { timeout: 10_000 }, async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-reclamation-race-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const instances: SoundscaperDesktopProjectLibraryMain[] = [];
	const leaseTtlMs = 30_000;
	let now = Date.now();
	context.mock.method(Date, 'now', () => now);
	context.after(async () => {
		try { for (const main of instances.reverse()) await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	async function start(instanceId: string) {
		const main = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId },
			onLeaseLost: () => undefined, testControl: { leaseTtlMs, renewIntervalMs: 10_000, checkpoint: null },
		});
		instances.push(main);
		return main;
	}
	const pcm = Buffer.alloc(20);
	pcm.writeUInt32LE(4);
	pcm.writeFloatLE(-0, 4);
	pcm.writeFloatLE(0.125, 8);
	const sha256 = fixtureSha256(pcm);
	const input = createAudioSource({ id: 'input', frameCount: 4, channelCount: 1 });
	const frozen = createAudioSource({ ...input, id: 'frozen', storageKey: 'same-freeze-body', chunkFrames: 4, contentSha256: sha256 });
	const clip = createAudioClip({ id: 'clip', sourceId: input.id, durationFrames: 4 });
	const track = createAudioTrack({ id: 'track', clipIds: [clip.id] });
	const originalProject = createSoundscaperProject({ id: 'reclamation-original', sources: [input, frozen], clips: [clip],
		tracks: [{ ...track, audioFreeze: { schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id,
			renderStartFrame: 0, renderFrameCount: 4, inputDigestSha256: sha256, rackDigestSha256: sha256,
			automationDigestSha256: sha256, freshnessDigestSha256: sha256 } }],
	});
	async function publish(main: SoundscaperDesktopProjectLibraryMain, project: typeof originalProject, publicationId: string) {
		const session = main.openSession(handshake);
		const { metadataRevision } = await session.listProjects();
		const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, createHash('sha256').update(JSON.stringify(project)).digest('hex'));
		assert.equal(bodies.length, 1);
		const admission = await session.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision, project, bodies, expectedProject: null });
		assert.deepEqual(admission.requiredBodyIndexes, [0]);
		await session.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes: pcm });
		return { session, bundle: await session.finishPublication({ publicationId }) };
	}
	const initial = await start('first-writer');
	const { session, bundle } = await publish(initial, originalProject, '1'.repeat(48));
	const relativeFile = freezeRelativeFileForSoundscaperDesktopLibraryBinding(bundle.bodies[0].bindingId);
	const mediaFile = join(paths.managedMediaRoot, relativeFile);
	assert.deepEqual(await readFile(mediaFile), pcm);
	await session.deleteProject({ projectId: originalProject.id, expectedMetadataRevision: bundle.metadataRevision,
		expectedProject: { projectRevision: bundle.project.projectRevision, projectSha256: bundle.project.sha256 } });
	await initial.close();
	using database = new DatabaseSync(paths.databasePath);
	// Drop the superseded audit row as ordinary journal retention eventually would.
	assert.equal(database.prepare("DELETE FROM publication_journal WHERE state = 'complete' AND project_id = ?").run(originalProject.id).changes, 1);

	let reachedMedia!: () => void;
	let resumeReclamation!: () => void;
	const inspected = new Promise<void>(resolve => { reachedMedia = resolve; });
	const held = new Promise<void>(resolve => { resumeReclamation = resolve; });
	const lstat = filesystem.lstat;
	let firstInspection = true;
	const probe = context.mock.method(filesystem, 'lstat', async (...args: Parameters<typeof lstat>) => {
		const details = await lstat(...args);
		if (firstInspection && String(args[0]) === mediaFile) {
			firstInspection = false;
			reachedMedia();
			await held;
		}
		return details;
	});
	syncBuiltinESMExports();
	const stale = start('replaced-reclaimer');
	try {
		await Promise.race([inspected, stale]);
		assert.equal(database.prepare('SELECT COUNT(*) AS count FROM managed_bodies').get()?.count, 0);
		now += leaseTtlMs + 1;
		const current = await start('successor-writer');
		assert.equal(current.snapshot().writer.tookOverStaleLease, true);
		const copy = { ...originalProject, id: 'reclamation-successor' };
		const republished = await publish(current, copy, '2'.repeat(48));
		const body = republished.bundle.bodies[0];
		assert.equal(body.bindingId, bundle.bodies[0].bindingId);
		assert.deepEqual(await readFile(mediaFile), pcm);
		resumeReclamation();
		await assert.rejects(stale, /writer lease no longer owns its fence/u);
		assert.deepEqual(await republished.session.readProjectBundle(copy.id), republished.bundle);
		assert.deepEqual(Buffer.from(await republished.session.readBodyChunk({ projectId: copy.id,
			metadataRevision: republished.bundle.metadataRevision, projectRevision: republished.bundle.project.projectRevision,
			projectSha256: republished.bundle.project.sha256, body, offset: 0, length: pcm.length })), pcm);
	} finally {
		resumeReclamation();
		await Promise.allSettled([stale]);
		probe.mock.restore();
		syncBuiltinESMExports();
	}
});
