/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { createHash, type Hash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readdirSync } from 'node:fs';
import filesystem from 'node:fs/promises';
import { lstat, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { deferred } from './helpers/async-test-control.ts';

import {
	createSoundscaperDesktopProjectLibraryTransferBodies,
	validateSoundscaperDesktopProjectLibraryHostBundle,
} from '../desktop/soundscaper-project-library-transfer-contract.ts';
import {
	createLegacySoundscaperDesktopLibraryFreezeMediaBinding,
	freezeRelativeFileForSoundscaperDesktopLibraryBinding,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	createAudioClip,
	createAudioSource,
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import {
	soundscaperDesktopBodiesForProject,
	validateSoundscaperDesktopBundle,
} from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';

test('unchanged freeze PCM keeps one content identity across project saves', () => {
	const first = frozenProject();
	const second = applySoundscaperProjectCommand(first, { type: 'project/rename', title: 'Renamed project' });
	const firstSha256 = documentDigest(first);
	const secondSha256 = documentDigest(second);
	assert.notEqual(firstSha256, secondSha256);
	assert.notEqual(first.revision, second.revision);

	const firstMain = createSoundscaperDesktopProjectLibraryTransferBodies(first, firstSha256);
	const secondMain = createSoundscaperDesktopProjectLibraryTransferBodies(second, secondSha256);
	assert.equal(firstMain[0]?.bindingId, secondMain[0]?.bindingId);
	assert.equal(firstMain[0]?.sha256, secondMain[0]?.sha256);

	const firstRenderer = soundscaperDesktopBodiesForProject(
		SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, first, firstSha256,
	).bodies;
	const secondRenderer = soundscaperDesktopBodiesForProject(
		SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, second, secondSha256,
	).bodies;
	assert.equal(firstRenderer[0]?.bindingId, secondRenderer[0]?.bindingId);
	assert.deepEqual(firstRenderer, firstMain);
	assert.deepEqual(secondRenderer, secondMain);
});

test('startup retires only uncommitted freeze stages after an interrupted renderer upload', {
	skip: process.platform !== 'linux', timeout: 15_000,
}, async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-interrupted-freeze-'));
	const paths = createSoundscaperDesktopProjectLibraryPaths(root);
	const stageRoot = join(paths.libraryRoot, 'stage');
	const stagedProjectPath = join(root, 'project.json');
	const partialChunkBytes = 13;
	const testControl = { leaseTtlMs: 1_000, renewIntervalMs: 300, checkpoint: null };
	context.after(async () => rm(root, { recursive: true, force: true }));
	await writeFile(stagedProjectPath, JSON.stringify(frozenProject()));
	const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', `
		import { createHash } from 'node:crypto';
		import { readFile } from 'node:fs/promises';
		import { createSoundscaperDesktopProjectLibraryHandshake as handshake } from './desktop/soundscaper-project-library-contract.ts';
		import { SoundscaperDesktopProjectLibraryMain as Main } from './desktop/soundscaper-project-library-main.ts';
		import { createSoundscaperDesktopProjectLibraryTransferBodies as bodies } from './desktop/soundscaper-project-library-transfer-contract.ts';
		import { createSoundscaperProject } from './src/soundscaper/editor-project.ts';
		const main = await Main.start({ appDataPath: process.argv[1], handshake: handshake(), onLeaseLost() {},
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'freeze-child' }, testControl: ${JSON.stringify(testControl)} });
		const session = main.openSession(handshake());
		const priorId = '1'.repeat(48);
		const prior = createSoundscaperProject({ id: 'prior-project', title: 'Prior project' });
		await session.beginPublication({ publicationId: priorId, expectedMetadataRevision: 0, expectedProject: null, project: prior, bodies: [] });
		const priorResult = await session.finishPublication({ publicationId: priorId });
		const document = await readFile(process.argv[2], 'utf8');
		const project = JSON.parse(document);
		const publicationId = '2'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: priorResult.metadataRevision, expectedProject: null,
			project, bodies: bodies(project, createHash('sha256').update(document).digest('hex')) });
		await session.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes: new Uint8Array(${partialChunkBytes}) });
		process.stdout.write('stage ready\\n');
		setInterval(() => {}, 10_000);
	`, root, stagedProjectPath], { stdio: ['ignore', 'pipe', 'inherit'] });
	const exit = once(child, 'exit');
	context.after(async () => { child.kill('SIGKILL'); await exit; });
	const ready = await Promise.race([once(child.stdout, 'data'), exit]);
	assert.match(String(ready[0]), /stage ready/u);
	const staleStages = await readdir(stageRoot);
	assert.equal(staleStages.length, 2);
	const pcmStage = staleStages.find((name) => name.endsWith('-0001.stage'));
	assert.ok(pcmStage);
	const pcmStagePath = join(stageRoot, pcmStage);
	// The upload acknowledges stream consumption before the filesystem write completes.
	while ((await lstat(pcmStagePath)).size < partialChunkBytes) {
		await delay(10, undefined, { signal: context.signal });
	}
	assert.equal(child.kill('SIGKILL'), true);
	assert.equal((await exit)[1], 'SIGKILL');
	assert.equal((await lstat(pcmStagePath)).size, partialChunkBytes);
	const database = new DatabaseSync(paths.databasePath, { readOnly: true });
	try { assert.equal(database.prepare("SELECT count(*) AS n FROM publication_journal WHERE state = 'prepared'").get()?.n, 0); }
	finally { database.close(); }
	const unrelatedPath = join(stageRoot, 'copy-notes.txt');
	const unrelatedLink = join(stageRoot, `${'f'.repeat(48)}-0004.stage`);
	await writeFile(unrelatedPath, 'independent copy notes');
	await symlink(unrelatedPath, unrelatedLink);
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const restarted = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'freeze-reopen' },
		handshake, onLeaseLost: () => undefined, testControl,
	});
	try {
		const session = restarted.openSession(handshake);
		try {
			assert.equal((await session.readProjectBundle('prior-project'))?.project.name, 'Prior project');
			assert.equal(await session.readProjectBundle('content-identity-project'), null);
			assert.deepEqual((await readdir(stageRoot)).sort(), [unrelatedPath, unrelatedLink].map((path) => basename(path)).sort());
			assert.equal(await readFile(unrelatedLink, 'utf8'), 'independent copy notes');
		} finally { await session.close(); }
	} finally { await restarted.close(); }
});

test('content-addressed readers retain legacy freeze bodies with one authenticated project clone', context => {
	const project = frozenProject();
	const document = JSON.stringify(project);
	const projectSha256 = documentDigest(project);
	const bytes = new TextEncoder().encode(document);
	const currentBody = createSoundscaperDesktopProjectLibraryTransferBodies(project, projectSha256)[0]!;
	const legacyBinding = createLegacySoundscaperDesktopLibraryFreezeMediaBinding(
		String(project.id),
		JSON.stringify([currentBody.sourceId, currentBody.storageKey]),
		Number(project.revision),
		projectSha256,
	);
	const legacyBody = Object.freeze({ ...currentBody, bindingId: legacyBinding.id });
	const projectRow = {
		id: 'contentidentity',
		projectId: project.id,
		name: project.title,
		metadataFile: `contentidentity/${String(project.revision)}-${projectSha256}.json`,
		preferredProduct: 'soundscaper',
		updatedAtMs: 0,
		schemaFamily: 'soundscaper',
		schemaVersion: 1,
		projectRevision: project.revision,
		byteLength: bytes.byteLength,
		sha256: projectSha256,
	} as const;
	const metadata = {
		schemaVersion: 1,
		revision: 1,
		projects: [projectRow],
		media: [{
			id: legacyBinding.id,
			relativeFile: legacyBinding.relativeFile,
			category: 'audio-freeze',
			byteLength: legacyBody.byteLength,
			sha256: legacyBody.sha256,
		}],
	} as const;

	assert.equal(validateSoundscaperDesktopProjectLibraryHostBundle({
		metadata, document, bodies: [legacyBody],
	}, String(project.id)).bodies[0]?.bindingId, legacyBinding.id);
	const stringification = context.mock.method(JSON, 'stringify', JSON.stringify);
	const currentInventory = [{
		...metadata.media[0]!,
		id: currentBody.bindingId,
		relativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(currentBody.bindingId),
	}];
	assert.equal(validateSoundscaperDesktopProjectLibraryHostBundle({
		metadata: { ...metadata, media: currentInventory }, document, bodies: [currentBody],
	}, String(project.id)).bodies[0]?.bindingId, currentBody.bindingId);
	assert.equal(stringification.mock.calls.filter(({ arguments: [value] }) => (
		Array.isArray(value) && value[1] === project.id && value[2] === project.revision && value[3] === projectSha256
	)).length, 0, 'main must use current descriptors without deriving legacy bindings');
	stringification.mock.restore();

	const encoding = context.mock.method(TextEncoder.prototype, 'encode', TextEncoder.prototype.encode);
	const legacyDigestInput = JSON.stringify([currentBody.encoding, project.id, project.revision, projectSha256,
		JSON.stringify([currentBody.sourceId, currentBody.storageKey])]);
	assert.equal(validateSoundscaperDesktopBundle(SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, {
		metadataRevision: 1, project: projectRow, document, bodies: [currentBody],
	}, String(project.id)).bundle.bodies[0]?.bindingId, currentBody.bindingId);
	assert.equal(encoding.mock.calls.filter(({ arguments: [value] }) => value === legacyDigestInput).length, 0,
		'a current body must not generate the legacy digest');
	const cloning = context.mock.method(globalThis, 'structuredClone', structuredClone);
	assert.equal(validateSoundscaperDesktopBundle(SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, {
		metadataRevision: 1, project: projectRow, document, bodies: [legacyBody],
	}, String(project.id)).bundle.bodies[0]?.bindingId, legacyBinding.id);
	assert.equal(encoding.mock.calls.filter(({ arguments: [value] }) => value === legacyDigestInput).length, 1,
		'a legacy body still authenticates its distinct binding');
	assert.equal(cloning.mock.calls.filter(({ arguments: [value] }) => (
		typeof value === 'object' && value !== null && 'id' in value && value.id === project.id
	)).length, 1, 'the validated bundle provides the project for both descriptor versions');
});

test('a repeated offset cannot enter while its prior publication chunk awaits acknowledgement', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-overlapping-upload-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const paths = createSoundscaperDesktopProjectLibraryPaths(root);
	const bytes = Uint8Array.from({ length: 36 }, (_, index) => index);
	const project = frozenProject(createHash('sha256').update(bytes).digest('hex'));
	const descriptor = createSoundscaperDesktopProjectLibraryTransferBodies(project, documentDigest(project))[0]!;
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'overlapping-upload' },
		handshake, onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(root, { recursive: true, force: true });
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [descriptor],
	});
	const chunk = { publicationId, bodyIndex: 0, offset: 0, bytes: bytes.slice(0, 18) };
	const first = session.writePublicationChunk(chunk);
	// Deliver the retry after the consumer takes the first chunk, before its acknowledgement runs.
	const retransmitted = Promise.resolve().then(() => session.writePublicationChunk(chunk));
	const [acknowledged, duplicate] = await Promise.allSettled([first, retransmitted]);

	assert.deepEqual(acknowledged, { status: 'fulfilled', value: { bodyIndex: 0, nextOffset: 18, complete: false } });
	assert.equal(duplicate.status, 'rejected');
	assert.match(String(duplicate.reason), /publication chunk write is already pending/u);
	assert.deepEqual(await session.writePublicationChunk({ ...chunk, offset: 18, bytes: bytes.slice(18) }),
		{ bodyIndex: 0, nextOffset: 36, complete: true });
	const published = await session.finishPublication({ publicationId });
	assert.equal(published.project.projectId, project.id);
	const finalFile = join(paths.managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(descriptor.bindingId));
	assert.deepEqual(new Uint8Array(await readFile(finalFile)), bytes);
});

test('a chunk arriving before Begin acknowledges cannot enter the staged audio', { timeout: 5_000 }, async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-early-chunk-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const releaseStage = deferred<void>();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'early-chunk' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(root, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		releaseStage.resolve();
		try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const bytes = Uint8Array.from({ length: 36 }, (_value, index) => index);
	const project = frozenProject(createHash('sha256').update(bytes).digest('hex'));
	const publicationId = 'c'.repeat(48);
	const stageReached = deferred<void>();
	const open = filesystem.open;
	const paused = context.mock.method(filesystem, 'open', async (...args: Parameters<typeof open>) => {
		if (String(args[0]).endsWith('-0000.stage')) {
			stageReached.resolve();
			await releaseStage.promise;
		}
		return open(...args);
	});
	syncBuiltinESMExports();
	context.after(() => { paused.mock.restore(); syncBuiltinESMExports(); });
	const session = main.openSession(handshake);
	const beginning = session.beginPublication({
		publicationId, expectedMetadataRevision: 0, expectedProject: null, project,
		bodies: createSoundscaperDesktopProjectLibraryTransferBodies(project, documentDigest(project)),
	});
	await stageReached.promise;
	const chunk = { publicationId, bodyIndex: 0, offset: 0, bytes };
	const early = session.writePublicationChunk({ ...chunk, bytes: new Uint8Array(bytes.length) })
		.then(() => 'accepted', (error: unknown) => String(error));
	const observed = await Promise.race([early, new Promise<string>(resolve => setImmediate(() => resolve('pending')))]);
	releaseStage.resolve();
	assert.deepEqual((await beginning).requiredBodyIndexes, [0]);
	assert.match(await early, /publication has not been admitted/u);
	assert.match(observed, /publication has not been admitted/u);
	assert.equal((await session.writePublicationChunk(chunk)).complete, true);
	assert.equal((await session.finishPublication({ publicationId })).project.projectId, project.id);
});

test('native upload rejects a same-length PCM digest mismatch and accepts an exact retry', async context => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-freeze-digest-'));
	context.after(() => rm(root, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-freeze-digest' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const session = main.openSession(handshake);
		const bytes = Uint8Array.from({ length: 36 }, (_value, index) => index);
		const project = frozenProject(createHash('sha256').update(bytes).digest('hex'));
		const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, documentDigest(project));
		const request = { expectedMetadataRevision: 0, expectedProject: null, project, bodies };
		const firstId = 'c'.repeat(48);
		await session.beginPublication({ ...request, publicationId: firstId });
		const changed = bytes.slice();
		changed[0] = 0xff;
		assert.equal((await session.writePublicationChunk({ publicationId: firstId, bodyIndex: 0, offset: 0, bytes: changed })).complete, true);
		await assert.rejects(session.finishPublication({ publicationId: firstId }), /body failed declared SHA-256 integrity/u);
		assert.equal(await session.readProjectBundle(project.id), null);
		const paths = createSoundscaperDesktopProjectLibraryPaths(root);
		assert.deepEqual(await filesystem.readdir(join(paths.libraryRoot, 'stage')), []);

		const retryId = 'd'.repeat(48);
		await session.beginPublication({ ...request, publicationId: retryId });
		assert.equal((await session.writePublicationChunk({ publicationId: retryId, bodyIndex: 0, offset: 0, bytes })).complete, true);
		const saved = await session.finishPublication({ publicationId: retryId });
		assert.deepEqual(await session.readProjectBundle(project.id), saved);
		const path = join(paths.managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(bodies[0]!.bindingId));
		assert.deepEqual(new Uint8Array(await readFile(path)), bytes);
	} finally { await main.close(); }
});

test('a metadata save negotiates existing frozen PCM without upload or a temporary copy', async (context) => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-reused-freeze-'));
	const bytes = Uint8Array.from({ length: 36 }, (_value, index) => index);
	const digest = createHash('sha256').update(bytes).digest('hex');
	const { tracks, clips, sources, ...baseline } = frozenProject(digest);
	const alternates = Array.from({ length: 7 }, (_, index) => frozenProject(digest, `-${index + 2}`));
	const allTracks = [...tracks, ...alternates.flatMap(alternate => alternate.tracks)];
	const project = createSoundscaperProject({
		id: baseline.id, title: baseline.title, tracks: allTracks,
		clips: [...clips, ...alternates.flatMap(alternate => alternate.clips)],
		sources: [...sources, ...alternates.flatMap(alternate => alternate.sources)],
		sequences: [{ id: 'main-sequence', trackIds: allTracks.map(track => track.id) }],
		primarySequenceId: 'main-sequence',
	});
	const descriptors = createSoundscaperDesktopProjectLibraryTransferBodies(project, documentDigest(project));
	const descriptor = descriptors[0]!;
	const paths = createSoundscaperDesktopProjectLibraryPaths(root);
	const mediaPath = join(paths.managedMediaRoot,
		freezeRelativeFileForSoundscaperDesktopLibraryBinding(descriptor.bindingId));
	let inspectReusedStage = false;
	let reusedStageSharesBody = false;
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root,
		owner: { product: 'soundscaper', processId: 931, instanceId: 'reused-freeze-main' },
		handshake: createSoundscaperDesktopProjectLibraryHandshake(),
		onLeaseLost: () => undefined,
		testControl: {
			leaseTtlMs: 30_000,
			renewIntervalMs: 10_000,
			checkpoint: (phase: string) => {
				if (!inspectReusedStage || phase !== 'prepared') return;
				const stage = readdirSync(join(paths.libraryRoot, 'stage'))
					.find((name) => name.endsWith('-0001.stage'));
				assert.ok(stage);
				const staged = lstatSync(join(paths.libraryRoot, 'stage', stage));
				const existing = lstatSync(mediaPath);
				reusedStageSharesBody = staged.dev === existing.dev && staged.ino === existing.ino;
			},
		},
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(root, { recursive: true, force: true }); }
	});
	const session = main.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	context.after(() => session.close());
	const firstId = '1'.repeat(48);
	const firstAdmission = await session.beginPublication({
		publicationId: firstId, expectedMetadataRevision: 0, expectedProject: null,
		project, bodies: descriptors,
	});
	assert.deepEqual(firstAdmission.requiredBodyIndexes, [0, 1, 2, 3, 4, 5, 6, 7]);
	const callerBytes = bytes.slice();
	const admission = context.mock.method(Uint8Array.prototype, 'slice');
	const copying = context.mock.method(Uint8Array, 'from', Uint8Array.from);
	const writing = session.writePublicationChunk({
		publicationId: firstId, bodyIndex: 0, offset: 0, bytes: callerBytes,
	});
	callerBytes.fill(0);
	assert.equal((await writing).complete, true);
	for (const bodyIndex of firstAdmission.requiredBodyIndexes.slice(1)) {
		await session.writePublicationChunk({ publicationId: firstId, bodyIndex, offset: 0, bytes });
	}
	const first = await session.finishPublication({ publicationId: firstId });
	assert.equal(admission.mock.calls.filter(({ result }) => result?.byteLength === bytes.byteLength).length, 8);
	assert.equal(copying.mock.calls.filter(({ arguments: [value] }) => (
		value instanceof Uint8Array && value.byteLength === bytes.byteLength
	)).length, 0, 'staging writes the detached admission bytes without copying them again');
	admission.mock.restore();
	copying.mock.restore();
	assert.deepEqual(new Uint8Array(await readFile(mediaPath)), bytes);
	inspectReusedStage = true;
	const renamed = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Renamed project' });
	const secondId = '2'.repeat(48);
	const hashPrototype = Object.getPrototypeOf(createHash('sha256')) as Hash;
	const hashing = context.mock.method(hashPrototype, 'digest');
	const bodyHashes = () => hashing.mock.calls.filter(({ result }) => result === digest).length;
	const { result: secondAdmission, readinessPromises: reusedPromises } = await countReadinessPromises(() => session.beginPublication({
		publicationId: secondId, expectedMetadataRevision: first.metadataRevision,
		expectedProject: { projectRevision: first.project.projectRevision, projectSha256: first.project.sha256 },
		project: renamed, bodies: createSoundscaperDesktopProjectLibraryTransferBodies(renamed, documentDigest(renamed)),
	}));
	assert.deepEqual(secondAdmission.requiredBodyIndexes, []);
	assert.equal(reusedPromises, 0, 'reused bodies require no upload stream');
	assert.equal(bodyHashes(), 16, 'each unchanged body is hashed at admission and after linking');
	await assert.rejects(session.writePublicationChunk({
		publicationId: secondId, bodyIndex: 0, offset: 0, bytes,
	}), /sequential/iu);
	const second = await session.finishPublication({ publicationId: secondId });
	assert.equal(second.project.name, 'Renamed project');
	assert.equal(reusedStageSharesBody, true);
	assert.equal(bodyHashes(), 24, 'materialization still authenticates every reused final');

	inspectReusedStage = false;
	await rm(mediaPath);
	const third = applySoundscaperProjectCommand(renamed, { type: 'project/rename', title: 'Restored body' });
	const thirdId = '3'.repeat(48);
	const { result: thirdAdmission, readinessPromises: mixedPromises } = await countReadinessPromises(() => session.beginPublication({
		publicationId: thirdId, expectedMetadataRevision: second.metadataRevision,
		expectedProject: { projectRevision: second.project.projectRevision, projectSha256: second.project.sha256 },
		project: third, bodies: createSoundscaperDesktopProjectLibraryTransferBodies(third, documentDigest(third)),
	}));
	assert.deepEqual(thirdAdmission.requiredBodyIndexes, [0]);
	assert.equal(mixedPromises, 1, 'allocate a stream only for the missing body');
	await assert.rejects(session.writePublicationChunk({ publicationId: thirdId, bodyIndex: 1, offset: 0, bytes }), /sequential/iu);
	await session.writePublicationChunk({ publicationId: thirdId, bodyIndex: 0, offset: 0, bytes });
	const restored = await session.finishPublication({ publicationId: thirdId });
	assert.equal(restored.project.name, 'Restored body');

	let current = third;
	let committed = restored;
	for (const identical of [true, false]) {
		const replacement = `${mediaPath}.replacement`;
		await writeFile(replacement, identical ? bytes : new Uint8Array(bytes.byteLength));
		const edited = applySoundscaperProjectCommand(current, {
			type: 'project/rename', title: identical ? 'After an identical replacement' : 'After a changed replacement',
		});
		const publicationId = (identical ? '4' : '5').repeat(48);
		const beforeHashes = bodyHashes();
		const open = filesystem.open;
		let replaced = false;
		const stageOpen = context.mock.method(filesystem, 'open', async (...args: Parameters<typeof open>) => {
			if (!replaced && String(args[0]).endsWith('-0000.stage')) {
				await rename(replacement, mediaPath);
				replaced = true;
			}
			return open(...args);
		});
		syncBuiltinESMExports();
		try {
			const admission = session.beginPublication({
				publicationId, expectedMetadataRevision: committed.metadataRevision,
				expectedProject: { projectRevision: committed.project.projectRevision, projectSha256: committed.project.sha256 },
				project: edited, bodies: createSoundscaperDesktopProjectLibraryTransferBodies(edited, documentDigest(edited)),
			});
			if (identical) {
				assert.deepEqual((await admission).requiredBodyIndexes, []);
				assert.equal(bodyHashes() - beforeHashes, 17, 'the replacement inode requires a fresh pre-link hash');
				committed = await session.finishPublication({ publicationId });
				current = edited;
			} else await assert.rejects(admission, /SHA-256 snapshot verification/u);
		} finally { stageOpen.mock.restore(); syncBuiltinESMExports(); }
		assert.equal(replaced, true);
		assert.equal((await session.listProjects()).metadataRevision, committed.metadataRevision);
		assert.deepEqual(await readdir(join(paths.libraryRoot, 'stage')), []);
	}
	hashing.mock.restore();
	const afterCorruption = applySoundscaperProjectCommand(current, { type: 'project/rename', title: 'Again' });
	await assert.rejects(session.beginPublication({
		publicationId: '6'.repeat(48), expectedMetadataRevision: committed.metadataRevision,
		expectedProject: { projectRevision: committed.project.projectRevision, projectSha256: committed.project.sha256 },
		project: afterCorruption, bodies: createSoundscaperDesktopProjectLibraryTransferBodies(afterCorruption, documentDigest(afterCorruption)),
	}), /SHA-256/iu);
});

async function countReadinessPromises<Result>(operation: () => Promise<Result>) {
	let readinessPromises = 0;
	const hook = createHook({ init(_id, type) {
		if (type === 'PROMISE' && /at new PublicationByteStream\b/u.test(new Error().stack ?? '')) readinessPromises++;
	} });
	hook.enable();
	try { return { result: await operation(), readinessPromises }; }
	finally { hook.disable(); }
}

function frozenProject(contentSha256 = 'a'.repeat(64), suffix = '') {
	const live = audioSource(`live-source${suffix}`, `live-storage${suffix}`, 'b'.repeat(64));
	const freeze = audioSource(`freeze-source${suffix}`, `freeze-storage${suffix}`, contentSha256);
	const clip = createAudioClip({
		id: `live-clip${suffix}`,
		sourceId: live.id,
		title: 'Live clip',
		timelineStartFrame: 0,
		durationFrames: 4,
		sourceStartFrame: 0,
		sourceDurationFrames: 4,
	});
	const track = createAudioTrack({
		id: `frozen-track${suffix}`,
		name: 'Frozen track',
		clipIds: [clip.id],
		audioFreeze: {
			schemaVersion: 1,
			derivedSourceId: freeze.id,
			inputDigestSha256: '1'.repeat(64),
			rackDigestSha256: '2'.repeat(64),
			automationDigestSha256: '3'.repeat(64),
			freshnessDigestSha256: '4'.repeat(64),
			renderStartFrame: 0,
			renderFrameCount: 4,
			capturePosition: 'post-insert-pre-strip',
		},
	});
	return createSoundscaperProject({
		id: 'content-identity-project',
		title: 'Content identity project',
		sources: [live, freeze],
		clips: [clip],
		tracks: [track],
		sequences: [{ id: 'main-sequence', trackIds: [track.id] }],
		primarySequenceId: 'main-sequence',
	});
}

function audioSource(id: string, storageKey: string, contentSha256: string) {
	return createAudioSource({
		id,
		storageKey,
		contentSha256,
		frameCount: 4,
		channelCount: 2,
		sampleRate: 48_000,
		originalSampleRate: 48_000,
		sampleFormat: 'float32',
		chunkFrames: 65_536,
	});
}

function documentDigest(value: unknown): string {
	return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}
