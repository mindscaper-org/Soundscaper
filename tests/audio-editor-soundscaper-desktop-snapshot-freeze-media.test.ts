/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { captureSessionSnapshot, snapshotProjectState } from '../src/common/editor/session-snapshots.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import {
	acquireSoundscaperDesktopFreezeBodies,
	prepareSoundscaperDesktopFreezeUpload,
	streamSoundscaperDesktopFreezeBody,
} from '../src/soundscaper/desktop-project-library-freeze-media.ts';
import { snapshotSoundscaperDesktopProject, soundscaperDesktopBodiesForProject, validateSoundscaperDesktopBundle } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';

for (const withLiveIdentity of [false, true]) test(`desktop freeze transfer resolves saved snapshot media${withLiveIdentity ? ' through a reused live source ID' : ' through its alias'}`, async () => {
	const samples = Float32Array.of(0.25, -0.5);
	const packet = new Uint8Array(4 + samples.byteLength);
	const view = new DataView(packet.buffer);
	view.setUint32(0, samples.length, true);
	samples.forEach((value, index) => view.setFloat32(4 + index * 4, value, true));
	const hash = digestBytes(packet);
	const input = createAudioSource({ id: 'input', frameCount: samples.length, channelCount: 1 });
	const frozen = createAudioSource({ ...input, id: 'freeze-result', storageKey: 'capture:original',
		chunkFrames: samples.length, contentSha256: hash });
	const clip = createAudioClip({ id: 'clip', sourceId: input.id, durationFrames: samples.length });
	const track = createAudioTrack({ id: 'freeze-track', clipIds: [clip.id] });
	const original = createSoundscaperProject({ id: 'desktop-snapshot-freeze', sources: [input, frozen], clips: [clip],
		tracks: [{ ...track, audioFreeze: { schemaVersion: 1, capturePosition: 'post-insert-pre-strip',
			derivedSourceId: frozen.id, renderStartFrame: 0, renderFrameCount: samples.length,
			inputDigestSha256: hash, rackDigestSha256: hash, automationDigestSha256: hash, freshnessDigestSha256: hash } }],
	});
	const alias = { ...frozen, id: 'saved-freeze' };
	const captured = captureSessionSnapshot(original, { id: 'frozen-edit', name: 'Frozen edit', createdAt: original.createdAt }, [input.id, frozen.id]);
	const saved = { ...captured, sourceIds: [input.id, alias.id], sourceBindings: { [alias.id]: frozen.id } };
	const active = createSoundscaperProject({ ...original, featureRequirements: undefined, tracks: [track],
		sources: [input, alias, ...(withLiveIdentity ? [{ ...frozen, storageKey: 'capture:replacement', contentSha256: 'f'.repeat(64) }] : [])] });
	const project = { ...active, metadata: { ...active.metadata, sessionSnapshots: [saved] } };
	assert.ok(snapshotProjectState(project, saved).sources.some(source => source.id === frozen.id && source.storageKey === frozen.storageKey));
	const publication = snapshotSoundscaperDesktopProject(PROFILE, project);
	const entryId = 'snapshotfreeze';
	const bodies = soundscaperDesktopBodiesForProject(PROFILE, project, publication.sha256).bodies;
	assert.deepEqual(bodies.map(body => [body.sourceId, body.storageKey, body.sha256]), [[frozen.id, frozen.storageKey, hash]]);
	const snapshot = validateSoundscaperDesktopBundle(PROFILE, { metadataRevision: 1, document: publication.document, bodies,
		project: { id: entryId, projectId: project.id, name: project.title,
			metadataFile: `${entryId}/0-${publication.sha256}.json`, preferredProduct: 'soundscaper', updatedAtMs: 0,
			schemaFamily: 'soundscaper', schemaVersion: 1, projectRevision: 0,
			byteLength: publication.byteLength, sha256: publication.sha256 } }, project.id);

	const readPort = {
		async *readSourceChunks(key: string) { assert.equal(key, frozen.storageKey); yield [samples]; },
	};
	const upload = prepareSoundscaperDesktopFreezeUpload(publication.project, bodies);
	assert.equal(upload.byteLength, packet.byteLength);
	for (const stream of [streamSoundscaperDesktopFreezeBody.bind(undefined, project), upload.stream]) {
		const uploaded: Uint8Array[] = [];
		await stream(bodies[0]!, readPort, (_offset, bytes) => { uploaded.push(bytes.slice()); });
		assert.deepEqual(Buffer.concat(uploaded), Buffer.from(packet));
	}
	const cancelled = new DOMException('Upload cancelled', 'AbortError');
	await assert.rejects(upload.stream(bodies[0]!, readPort, () => assert.fail('Cancelled upload cannot deliver bytes.'),
		AbortSignal.abort(cancelled)), error => error === cancelled);

	const acquired = await acquireSoundscaperDesktopFreezeBodies(snapshot, { readBodyChunk: async () => packet }, {
		getSourceMetadata: () => null,
		readSourceChunks: () => assert.fail('No stored source is present.'),
		beginSourceWrite: async key => {
			assert.equal(key, frozen.storageKey);
			return { framesWritten: samples.length, write: async channels => { assert.deepEqual(channels, [samples]); },
				commit: async () => ({ id: key }), abort: async () => undefined };
		},
		discardSourceIfCurrent: () => assert.fail('The verified transfer must remain committed.'),
	});
	assert.equal(acquired.acquiredBodyCount, 1);
	acquired.commit();
});
