/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createTestTempDirectory } from './helpers/test-temp-directory.ts';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { SoundscaperDesktopProjectLibraryManagedBodies } from '../desktop/soundscaper-project-library-managed-bodies.ts';
import { createSoundscaperDesktopLibraryFreezeMediaBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryContentAddressedBodies, validateSoundscaperDesktopProjectLibraryTransferBody } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { SoundscaperDesktopProjectLibraryTransferService } from '../desktop/soundscaper-project-library-transfer-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

const FREEZE_BODIES = 32;

test('warm native Freeze Opens reuse the validated document with the same live ordered body descriptors', { timeout: 15_000 }, async context => {
	const appDataPath = await createTestTempDirectory(context, 'soundscaper-freeze-transfer-proof-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-freeze-open-proof' },
	});
	try {
		const pcm = new Uint8Array(20);
		const samples = new DataView(pcm.buffer);
		samples.setUint32(0, 4, true);
		samples.setFloat32(4, -0, true);
		samples.setFloat32(8, 0.125, true);
		const project = frozenProject(createHash('sha256').update(pcm).digest('hex'));
		const identities = new Set(project.sources.flatMap(({ id, storageKey }) => [id, storageKey]));
		const utf8 = TextEncoder.prototype.encode;
		let identityEncodes = 0;
		const observedIdentityBytes = context.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, value?: string) {
			if (value !== undefined && identities.has(value) && /boundedIdentity|bodyIdentity/u.test(new Error().stack ?? '')) identityEncodes++;
			return utf8.call(this, value);
		});
		const bodies = createSoundscaperDesktopProjectLibraryContentAddressedBodies(project);
		const first = bodies[0];
		assert.ok(first);
		const session = main.openSession(handshake);
		const publicationId = 'c'.repeat(48);
		assert.deepEqual((await session.beginPublication({ publicationId, expectedMetadataRevision: 0,
			expectedProject: null, project, bodies })).requiredBodyIndexes, bodies.map((_, index) => index));
		for (let bodyIndex = 0; bodyIndex < bodies.length; bodyIndex++) {
			await session.writePublicationChunk({ publicationId, bodyIndex, offset: 0, bytes: pcm });
		}
		const saved = await session.finishPublication({ publicationId }).finally(() => { observedIdentityBytes.mock.restore(); });
		assert.equal(saved.document, JSON.stringify(project));
		assert.deepEqual(saved.bodies, bodies);
		assert.equal(identityEncodes, 0);
		const open = () => session.readProjectBundle(project.id);
		const parse = JSON.parse;
		let opensParsed = 0;
		const observedParse = context.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]): unknown => {
			if (text === saved.document) opensParsed++;
			return parse(text, reviver) as unknown;
		});
		const digest = context.mock.method(Hash.prototype, 'digest');
		const getDescriptor = Object.getOwnPropertyDescriptor;
		let descriptorChecks = 0;
		const observedDescriptors = context.mock.method(Object, 'getOwnPropertyDescriptor', (value: object, key: PropertyKey) => {
			if (key === 'encoding' && 'kind' in value && value.kind === 'audio-freeze') descriptorChecks += 1;
			return getDescriptor(value, key);
		});
		const inventories = context.mock.method(SoundscaperDesktopProjectLibraryManagedBodies.prototype, 'readRevisionDescriptors');
		const bodyIds = new Set(bodies.map(({ bindingId }) => bindingId));
		let indexedDescriptors = 0;
		const set = Map.prototype.set;
		const descriptorCache = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
			if (typeof id === 'string' && bodyIds.has(id) && value && typeof value === 'object' && 'json' in value) indexedDescriptors++;
			return set.call(this, id, value);
		});
		let exactDocumentParses: number;
		let newAuthorityParses: number;
		let exactOpenDescriptorChecks: number;
		let changedCatalogDescriptorChecks: number;
		try {
			for (let index = 0; index < 6; index++) assert.deepEqual(await open(), saved);
			exactDocumentParses = opensParsed;
			exactOpenDescriptorChecks = descriptorChecks;
			assert.equal(digest.mock.calls.filter(({ result }) => result === saved.project.sha256).length, 6);
			const secondId = 'd'.repeat(48);
			await session.beginPublication({ publicationId: secondId, expectedMetadataRevision: saved.metadataRevision,
				expectedProject: null, project: createSoundscaperProject({ id: 'unrelated', title: 'Unrelated Save' }), bodies: [] });
			const other = await session.finishPublication({ publicationId: secondId });
			const refreshed = { ...saved, metadataRevision: other.metadataRevision };
			const before = opensParsed;
			const beforeDescriptors = descriptorChecks;
			assert.deepEqual(await open(), refreshed);
			assert.deepEqual(await open(), refreshed);
			newAuthorityParses = opensParsed - before;
			changedCatalogDescriptorChecks = descriptorChecks - beforeDescriptors;
			assert.deepEqual(await session.readBodyChunk({ projectId: project.id, metadataRevision: other.metadataRevision,
				projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256,
				body: first, offset: 0, length: pcm.byteLength }), pcm);
		} finally {
			observedDescriptors.mock.restore(); observedParse.mock.restore(); digest.mock.restore();
			inventories.mock.restore(); descriptorCache.mock.restore();
		}
		const openInventories = inventories.mock.calls.filter(({ arguments: [id] }) => id === project.id);
		assert.equal(openInventories.length, 8);
		assert.deepEqual({ lists: new Set(openInventories.map(({ result }) => result)).size, indexedDescriptors },
			{ lists: 1, indexedDescriptors: FREEZE_BODIES + 1 });

		const { databasePath, projectsRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		using database = new DatabaseSync(databasePath);
		const setDescriptor = database.prepare('UPDATE managed_bodies SET descriptor_json = ? WHERE body_id = ?');
		const exactDescriptor = JSON.stringify(first);
		const changedDescriptor = JSON.stringify({ ...first, storageKey: first.storageKey.replace('freeze', 'edited') });
		assert.notEqual(changedDescriptor, exactDescriptor);
		assert.equal(changedDescriptor.length, exactDescriptor.length);
		setDescriptor.run(changedDescriptor, first.bindingId);
		await assert.rejects(open(), /freeze body set.*conflicts with the document/u);
		setDescriptor.run(exactDescriptor, first.bindingId);
		assert.deepEqual((await open())?.bodies, bodies);
		const setOrdinal = database.prepare('UPDATE project_revision_bodies SET ordinal = ? WHERE project_id = ? AND project_revision = ? AND ordinal = ?');
		const swapOrdinals = () => {
			for (const [next, previous] of [[FREEZE_BODIES, 0], [0, 1], [1, FREEZE_BODIES]] as const) {
				setOrdinal.run(next, project.id, project.revision, previous);
			}
		};
		swapOrdinals();
		await assert.rejects(open(), /freeze body set.*conflicts with the document/u);
		swapOrdinals();
		assert.deepEqual((await open())?.bodies, bodies);
		const changedDocument = saved.document.replace('Saved Freeze', 'Other Freeze');
		assert.notEqual(changedDocument, saved.document);
		assert.equal(Buffer.byteLength(changedDocument), saved.project.byteLength);
		const documentPath = join(projectsRoot, saved.project.metadataFile);
		await writeFile(documentPath, changedDocument, 'utf8');
		await assert.rejects(open(), /failed SHA-256 snapshot verification/u);
		await writeFile(documentPath, saved.document, 'utf8');
		assert.deepEqual((await open())?.bodies, bodies);

		const catalogText = database.prepare('SELECT json FROM library_metadata WHERE singleton = 1').get()?.json;
		assert.ok(typeof catalogText === 'string');
		const metadata = parse(catalogText) as unknown;
		let rawBodies: unknown = saved.bodies;
		const raw = SoundscaperDesktopProjectLibraryTransferService.create({ host: {
			readProjectBundle: () => Promise.resolve({ metadata, document: saved.document, bodies: rawBodies }),
			readBodyChunk: () => Promise.reject(new Error('The raw fixture only reads bundles')),
		} }).openSession(handshake);
		assert.deepEqual((await raw.readProjectBundle(project.id))?.bodies, bodies);
		rawBodies = Object.freeze([Object.freeze({ ...first, extraField: true }), ...bodies.slice(1)]);
		await assert.rejects(raw.readProjectBundle(project.id), /freeze body descriptor has missing or unsupported fields/u);
		context.diagnostic(`Document bytes parsed over six exact native Opens: ${String(exactDocumentParses * saved.project.byteLength)}`);
		context.diagnostic(`Freeze descriptor checks in native Opens: ${String(exactOpenDescriptorChecks)} initial session, ${String(changedCatalogDescriptorChecks)} after another Save`);
		assert.deepEqual({ exactDocumentParses, newAuthorityParses }, { exactDocumentParses: 1, newAuthorityParses: 1 });
		assert.ok(exactOpenDescriptorChecks <= FREEZE_BODIES);
		assert.equal(changedCatalogDescriptorChecks, 0);
	} finally { await main.close(); }
});

test('native Freeze identity bounds count exact UTF-8 bytes at each admitted boundary', () => {
	const digest = '2'.repeat(64);
	const kind = 'audio-freeze';
	const encoding = 'audio-f32le-chunks-v1';
	const mimeType = 'application/vnd.soundscaper.audio-f32le-chunks';
	const byteLength = 20;
	const storageKey = '🎙'.repeat(1_024);
	for (const sourceId of [`${'音'.repeat(1_365)}a`, `${'\uD800'.repeat(1_365)}a`]) {
		assert.equal(new TextEncoder().encode(sourceId).byteLength, 4_096);
		const binding = createSoundscaperDesktopLibraryFreezeMediaBinding(sourceId, storageKey, byteLength, digest);
		const bindingId = `f${createHash('sha256').update(JSON.stringify([encoding, sourceId, storageKey, byteLength, digest])).digest('hex')}`;
		const descriptor = { kind, encoding, mimeType, byteLength, sourceId, storageKey, bindingId, sha256: digest };
		assert.equal(binding.id, bindingId);
		assert.deepEqual(validateSoundscaperDesktopProjectLibraryTransferBody(descriptor), descriptor);
		for (const [invalidSource, invalidKey] of [[`${sourceId}x`, storageKey], [sourceId, `${storageKey}x`]] as const) {
			assert.throws(() => createSoundscaperDesktopLibraryFreezeMediaBinding(invalidSource, invalidKey, byteLength, digest), /byte limit/u);
			assert.throws(() => validateSoundscaperDesktopProjectLibraryTransferBody({ ...descriptor, sourceId: invalidSource, storageKey: invalidKey }), /invalid/u);
		}
	}
});

function frozenProject(sha: string) {
	const input = createAudioSource({ id: 'input', frameCount: 4, channelCount: 1 });
	const frozen = createFixtureArray(FREEZE_BODIES, (index) => {
		const source = createAudioSource({ ...input, id: `freeze-source-${String(index)}`,
			storageKey: `freeze-storage-${String(index)}`, chunkFrames: 4, contentSha256: sha });
		const clip = createAudioClip({ id: `clip-${String(index)}`, sourceId: input.id, durationFrames: 4 });
		const track = createAudioTrack({ id: `track-${String(index)}`, clipIds: [clip.id], audioFreeze: {
			schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: source.id, renderStartFrame: 0,
			renderFrameCount: 4, inputDigestSha256: sha, automationDigestSha256: sha, rackDigestSha256: sha, freshnessDigestSha256: sha,
		} });
		return { source, clip, track };
	});
	return createSoundscaperProject({ id: 'freeze-open-proof', title: 'Saved Freeze',
		metadata: { comments: '音形.wav · '.repeat(24_576) }, sources: [input, ...frozen.map(part => part.source)],
		tracks: frozen.map(part => part.track), clips: frozen.map(part => part.clip),
		sequences: [{ id: 'main-sequence', trackIds: frozen.map(part => part.track.id) }], primarySequenceId: 'main-sequence' });
}
