/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash, Hash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	createSoundscaperDesktopLibraryFreezeMediaBinding,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING as encoding,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryContentAddressedBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { normalizeAudioTrackFreezeV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { captureSessionSnapshot } from '../src/common/editor/session-snapshots.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

test('native Save and Open reuse exact Freeze bindings across named session snapshots', async context => {
	const bytes = new Uint8Array(36);
	const pcm = new DataView(bytes.buffer);
	pcm.setUint32(0, 4, true);
	pcm.setFloat32(4, 0.125, true);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const freezeCount = 8;
	const snapshotCount = 24;
	const alias = 'alternate-freeze-source';
	const project = frozenProject(freezeCount, sha256);
	const currentBodies = createSoundscaperDesktopProjectLibraryContentAddressedBodies(project);
	assert.equal(currentBodies.length, freezeCount);
	const expected = [...currentBodies];
	const snapshotSetup = { createdAt: project.updatedAt };
	const sourceIds = project.sources.map(source => source.id);
	const snapshots = createFixtureArray(snapshotCount, (index) => captureSessionSnapshot(project, {
		...snapshotSetup, id: `snapshot-${String(index)}`, name: `Saved arrangement ${String(index + 1)}`,
	}, sourceIds));
	for (const [alternateIndex, body] of currentBodies.slice(0, 2).entries()) {
		const aliased = createSoundscaperDesktopLibraryFreezeMediaBinding(alias, body.storageKey, bytes.length, sha256);
		expected.push({ ...body, sourceId: alias, bindingId: aliased.id });
		const aliasView = { ...project, tracks: project.tracks.map((track, index) => index === alternateIndex
			? { ...track, audioFreeze: { ...normalizeAudioTrackFreezeV1(track.audioFreeze), derivedSourceId: alias } } : track) };
		snapshots.push({
			...captureSessionSnapshot(aliasView, { ...snapshotSetup, id: `alternate-${String(alternateIndex)}`,
				name: `Alternate arrangement ${String(alternateIndex + 1)}` }, sourceIds),
			sourceBindings: { [body.sourceId]: alias },
		});
	}
	const saved = { ...project, metadata: { ...project.metadata, sessionSnapshots: snapshots } };
	assert.deepEqual(createSoundscaperDesktopProjectLibraryContentAddressedBodies(saved), expected);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-snapshot-freeze-bindings-'));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath: root, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'snapshot-freeze-bindings' },
	}).catch(async (error: unknown) => {
		await rm(root, { force: true, recursive: true }).catch(() => undefined);
		throw error;
	});
	context.after(async () => {
		try { await main.close(); } finally { await rm(root, { force: true, recursive: true }); }
	});
	const session = main.openSession(handshake);
	const publicationId = 'c'.repeat(48);
	const request = { publicationId, expectedMetadataRevision: 0, expectedProject: null, project: saved, bodies: expected };
	const update = context.mock.method(Hash.prototype, 'update');
	const bindingCount = () => update.mock.calls.filter(({ arguments: [data] }) => typeof data === 'string'
		&& data.startsWith(`["${encoding}",`)).length;
	const admission = await session.beginPublication(request);
	assert.deepEqual(admission.requiredBodyIndexes, expected.map((_, index) => index));
	for (const bodyIndex of admission.requiredBodyIndexes) {
		await session.writePublicationChunk({ publicationId, bodyIndex, offset: 0, bytes });
	}
	const finished = await session.finishPublication({ publicationId });
	assert.deepEqual(finished.bodies, expected);
	assert.equal(finished.document, JSON.stringify(saved));
	const publicationBindingCount = bindingCount();
	update.mock.resetCalls();
	assert.deepEqual(await session.readProjectBundle(project.id), finished);
	context.diagnostic(`Freeze binding hashes for Save: ${String(publicationBindingCount)}; Open: ${String(bindingCount())}`);
	assert.equal(bindingCount(), expected.length);
	assert.equal(publicationBindingCount, 3 * expected.length);
	assert.deepEqual(await session.readBodyChunk({
		projectId: project.id, metadataRevision: finished.metadataRevision, projectRevision: finished.project.projectRevision,
		projectSha256: finished.project.sha256, body: expected[expected.length - 1], offset: 0, length: bytes.length,
	}), bytes);
});

function frozenProject(count: number, contentSha256: string) {
	const parts = createFixtureArray(count, (index) => {
		const suffix = String(index);
		const source = { frameCount: 4, channelCount: 2, sampleRate: 48_000, originalSampleRate: 48_000,
			sampleFormat: 'float32' as const, chunkFrames: 65_536 };
		const live = createAudioSource({ ...source, id: `live-${suffix}`, storageKey: `live-${suffix}` });
		const freeze = createAudioSource({ ...source, id: `freeze-${suffix}`, storageKey: `freeze-${suffix}`, contentSha256 });
		const clip = createAudioClip({ id: `clip-${suffix}`, sourceId: live.id, durationFrames: 4 });
		const track = createAudioTrack({ id: `track-${suffix}`, clipIds: [clip.id], audioFreeze: {
			schemaVersion: 1, derivedSourceId: freeze.id, inputDigestSha256: '1'.repeat(64),
			rackDigestSha256: '2'.repeat(64), automationDigestSha256: '3'.repeat(64),
			freshnessDigestSha256: '4'.repeat(64), renderStartFrame: 0, renderFrameCount: 4,
			capturePosition: 'post-insert-pre-strip',
		} });
		return { live, freeze, clip, track };
	});
	return createSoundscaperProject({
		id: 'snapshot-freeze-project', title: 'Snapshot Freeze project', sources: parts.flatMap(({ live, freeze }) => [live, freeze]),
		clips: parts.map(({ clip }) => clip), tracks: parts.map(({ track }) => track),
		sequences: [{ id: 'main-sequence', trackIds: parts.map(({ track }) => track.id) }], primarySequenceId: 'main-sequence',
	});
}
