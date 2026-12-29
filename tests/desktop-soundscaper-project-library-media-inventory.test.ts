/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { readSoundscaperDesktopProjectLibraryMetadataSnapshot } from '../desktop/soundscaper-project-library-publication-persistence.ts';
import {
	createSoundscaperDesktopProjectLibraryTransferBodies,
	validateSoundscaperDesktopProjectLibraryHostBundle,
} from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray, createFixtureBytes } from './helpers/generated-fixture-arrays.ts';

test('native Opens index the exact Freeze inventory once across warm requests', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-open-freeze-inventory-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-inventory' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => {
		await rm(appDataPath, { recursive: true, force: true });
		throw error;
	});
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const session = main.openSession(handshake);
	const pcm = createFixtureBytes(36, (index) => index);
	const frozen = frozenProject(sha256(pcm));
	const plain = createSoundscaperProject({ id: 'plain-interview', title: 'Untouched dialogue' });
	const body = createSoundscaperDesktopProjectLibraryTransferBodies(frozen, sha256(JSON.stringify(frozen)))[0]!;
	const publicationId = 'c'.repeat(48);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: frozen, bodies: [body] });
	await session.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes: pcm });
	const savedFrozen = await session.finishPublication({ publicationId });
	const plainPublicationId = 'd'.repeat(48);
	await session.beginPublication({
		publicationId: plainPublicationId, expectedMetadataRevision: 1, expectedProject: null, project: plain, bodies: [],
	});
	const savedPlain = await session.finishPublication({ publicationId: plainPublicationId });
	const expectedFrozen = { ...savedFrozen, metadataRevision: savedPlain.metadataRevision };

	const { databasePath } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	using writer = new DatabaseSync(databasePath);
	const { metadata, row } = readSoundscaperDesktopProjectLibraryMetadataSnapshot(writer);
	assert.equal(metadata.media.length, 1);
	const mediaCount = 8_192;
	const media = createFixtureArray(mediaCount - 1, (index) => {
		const id = `f${sha256(`unrelated-freeze-${String(index)}`)}`;
		return { id, relativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(id),
			category: 'audio-freeze' as const, byteLength: 4, sha256: '0'.repeat(64) };
	});
	const storedBody = metadata.media[0]!;
	media.push(storedBody);
	const expanded = { ...metadata, media };
	const json = JSON.stringify(expanded);
	const write = writer.prepare('UPDATE library_metadata SET json = ?, digest = ? WHERE singleton = 1');
	write.run(json, sha256(json));
	try {
		assert.equal((await session.listProjects()).metadataRevision, savedPlain.metadataRevision);
		const inventoryVisits = await countInventoryVisits(mediaCount, media[0]!.id, async getVisited => {
			const repeats = 24;
			for (let index = 0; index < repeats; index++) {
				assert.deepEqual(await session.readProjectBundle(plain.id), savedPlain);
			}
			const plainVisits = getVisited();
			assert.deepEqual(await session.readProjectBundle(frozen.id), expectedFrozen);
			const firstFrozenVisits = getVisited() - plainVisits;
			for (let index = 0; index < repeats; index++) {
				assert.deepEqual(await session.readProjectBundle(frozen.id), expectedFrozen);
			}
			return { plain: plainVisits, firstFrozen: firstFrozenVisits, warmFrozen: getVisited() - plainVisits - firstFrozenVisits };
		});

		// A changed digest at the same catalog revision must never inherit the old inventory.
		const damaged = JSON.stringify({ ...expanded, media: [...media.slice(0, -1), { ...storedBody, sha256: '2'.repeat(64) }] });
		write.run(damaged, sha256(damaged));
		assert.deepEqual(await session.readProjectBundle(plain.id), savedPlain);
		await assert.rejects(session.readProjectBundle(frozen.id), /freeze body is absent from exact metadata inventory/u);
		write.run(json, sha256(json));
		const recovered = await session.readProjectBundle(frozen.id);
		assert.ok(recovered);
		assert.deepEqual(recovered, expectedFrozen);
		assert.deepEqual(await session.readBodyChunk({
			projectId: frozen.id, metadataRevision: recovered.metadataRevision, projectRevision: recovered.project.projectRevision,
			projectSha256: recovered.project.sha256, body: recovered.bodies[0], offset: 0, length: pcm.length,
		}), pcm);

		const raw = { metadata, document: expectedFrozen.document, bodies: expectedFrozen.bodies };
		assert.deepEqual(validateSoundscaperDesktopProjectLibraryHostBundle(raw, frozen.id), expectedFrozen);
		assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle(
			{ ...raw, metadata: { ...metadata, media: [storedBody, storedBody] } }, frozen.id,
		), /duplicate media id/u);
		const selected = metadata.projects.find(project => project.projectId === frozen.id)!;
		assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle({
			...raw, metadata: { ...metadata, projects: [selected, {
				...selected, id: 'alternate-entry', metadataFile: `alternate-entry/${String(selected.projectRevision)}-${selected.sha256}.json`,
			}] },
		}, frozen.id), /duplicate project identity/u);
		const unownedMetadata = { ...metadata, media: [storedBody] };
		const resolveUnownedMetadata = () => unownedMetadata;
		assert.deepEqual(validateSoundscaperDesktopProjectLibraryHostBundle(raw, frozen.id, undefined, resolveUnownedMetadata), expectedFrozen);
		unownedMetadata.media[0] = { ...storedBody, sha256: '3'.repeat(64) };
		assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle(
			raw, frozen.id, undefined, resolveUnownedMetadata,
		), /freeze body is absent from exact metadata inventory/u);
		assert.deepEqual(inventoryVisits, { plain: 0, firstFrozen: mediaCount, warmFrozen: 0 });
	} finally { write.run(row.json, row.digest); }
});

async function countInventoryVisits<T>(length: number, firstId: string, operation: (visited: () => number) => Promise<T>): Promise<T> {
	let visits = 0;
	const property = Object.getOwnPropertyDescriptor(Array.prototype, 'map')!;
	const map = Array.prototype.map;
	Object.defineProperty(Array.prototype, 'map', {
		...property,
		value: function observedMap(this: unknown[], mapper: (...args: unknown[]) => unknown, thisArg?: unknown) {
			const first = this[0] as { id?: string } | undefined;
			if (this.length === length && Object.isFrozen(this) && first?.id === firstId) visits += this.length;
			return map.call(this, mapper, thisArg);
		},
	});
	try { return await operation(() => visits); }
	finally { Object.defineProperty(Array.prototype, 'map', property); }
}

function frozenProject(digest: string) {
	const source = (id: string) => createAudioSource({
		id, storageKey: id, contentSha256: digest, frameCount: 4, channelCount: 2,
		sampleRate: 48_000, originalSampleRate: 48_000, sampleFormat: 'float32', chunkFrames: 65_536,
	});
	const live = source('live-source');
	const freeze = source('frozen-source');
	const clip = createAudioClip({
		id: 'live-clip', sourceId: live.id, title: 'Live clip', timelineStartFrame: 0,
		durationFrames: 4, sourceStartFrame: 0, sourceDurationFrames: 4,
	});
	const track = createAudioTrack({
		id: 'frozen-track', name: 'Frozen track', clipIds: [clip.id],
		audioFreeze: {
			schemaVersion: 1, derivedSourceId: freeze.id, inputDigestSha256: '1'.repeat(64),
			rackDigestSha256: '2'.repeat(64), automationDigestSha256: '3'.repeat(64),
			freshnessDigestSha256: '4'.repeat(64), renderStartFrame: 0, renderFrameCount: 4,
			capturePosition: 'post-insert-pre-strip',
		},
	});
	return createSoundscaperProject({
		id: 'frozen-interview', title: 'Frozen interview', tracks: [track], clips: [clip], sources: [live, freeze],
		sequences: [{ id: 'main-sequence', trackIds: [track.id] }], primarySequenceId: 'main-sequence',
	});
}

function sha256(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
}
