/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import type { SoundscaperProjectRecoveryChange } from '../src/soundscaper/editor-project-recovery-types.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { assertPcmSamplesEqual } from './helpers/assert-pcm-samples.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

const DIALOGUE = Float32Array.of(0.125, -0, -0.75, 0.25);
const MUSIC = Float32Array.of(-0.25, 0.5, 0.125, 0);
type Store = ReturnType<typeof createSoundscaperEphemeralProjectStore>;
type AudioSource = ReturnType<typeof createAudioSource>;

for (const damage of ['unrelated-metadata', 'missing-storage-key', 'explicit-invalid-key', 'missing-digest',
	'conflicting-digest', 'invalid-geometry', 'conflicting-source-id'] as const) {
	void test(`A real archive Recover Copy reopens verified PCM after ${damage}`, async context => {
		const { store: sender, project, dialogue, music } = await fixture(context);
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await recipient.close(); });
		const runtime = createSoundscaperScapeNativeRuntime();
		const archive = await runtime.exportScapeProject(project, sender);
		assert.ok(archive.blob);
		const damaged = await rewriteScapeProjectDocument(archive.blob, (value: unknown) => {
			const raw = value as { metadata: Record<string, unknown>; sources: Record<string, unknown>[] };
			const source = raw.sources[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-invalid-key') source.storageKey = null;
			else {
				delete source.storageKey;
				if (damage === 'missing-digest') delete source.contentSha256;
				if (damage === 'conflicting-digest') source.contentSha256 = 'f'.repeat(64);
				if (damage === 'invalid-geometry') source.frameCount = DIALOGUE.length + 1;
				if (damage === 'conflicting-source-id') raw.sources.push({ ...source, storageKey: 'competing-source-key' });
			}
		});
		const result = await runtime.importScapeProject(damaged, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const retainsDialogue = damage === 'missing-storage-key' || damage === 'unrelated-metadata';
		const normalizedMusic = { ...music, storageKey: music.id };
		assert.deepEqual(reopened.sources, retainsDialogue ? [dialogue, normalizedMusic] : [normalizedMusic]);
		assert.deepEqual(reopened.clips, retainsDialogue ? project.clips : project.clips.slice(1));
		const changes: readonly SoundscaperProjectRecoveryChange[] | undefined = result.recoveryChanges;
		assert.deepEqual(changes?.filter(change => change.path.endsWith('.storageKey')).map(change => change.path),
			damage === 'missing-storage-key' ? ['sources[0].storageKey'] : []);
		if (retainsDialogue) await assertStoredPcm(recipient, dialogue, DIALOGUE);
		else assert.equal(await recipient.getSourceMetadata(dialogue.id), null);
		await assertStoredPcm(recipient, normalizedMusic, MUSIC);
		const reexport = await runtime.exportScapeProject(reopened, recipient);
		assert.deepEqual(reexport.manifest.assets.map(asset => [asset.sourceId, asset.sha256]),
			reopened.sources.map(source => [source.id, source.contentSha256]));
	});
}

for (const exact of [true, false]) {
	void test(`Library Recover Copy checks ${exact ? 'matching' : 'different'} PCM under a missing audio storage key`, async context => {
		const { store, project, dialogue, music } = await fixture(context, exact ? DIALOGUE : MUSIC);
		await store.saveProject(project);
		const damagedSource: Record<string, unknown> = { ...dialogue };
		delete damagedSource.storageKey;
		const damaged = { ...project, sources: [damagedSource, music] };
		assert.throws(() => validateSoundscaperProject(damaged), /storageKey/u);
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspected = await recovery.inspect(project.id);
		assert.equal(inspected.candidates[0]?.status, 'repairable');
		const result = await recovery.recover(inspected, 0);
		const reopened = await store.loadProject(result.project.id);
		assert.ok(reopened);
		assert.deepEqual(reopened.sources, exact ? [dialogue, music] : [music]);
		assert.deepEqual(reopened.clips, exact ? project.clips : project.clips.slice(1));
		assert.deepEqual(result.changes.filter(change => change.path.endsWith('.storageKey')).map(change => change.path),
			exact ? ['sources[0].storageKey'] : []);
		if (exact) await assertStoredPcm(store, dialogue, DIALOGUE);
		await assertStoredPcm(store, music, MUSIC);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
	});
}

async function fixture(context: TestContext, dialoguePcm = DIALOGUE) {
	const store = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await store.close(); });
	const dialogue = audioSource('dialogue', 'dialogue', DIALOGUE);
	const music = audioSource('score', 'separate-score-pcm', MUSIC);
	const sources = [dialogue, music];
	const clips = sources.map((source, index) => createAudioClip({ id: `${source.id}-clip`, sourceId: source.id,
		durationFrames: source.frameCount, sourceDurationFrames: source.frameCount, timelineStartFrame: 12 + index * 32 }));
	const project = createSoundscaperProject({ id: 'recover-missing-audio-storage-key', sources, clips,
		tracks: clips.map(clip => createAudioTrack({ id: `${clip.id}-track`, clipIds: [clip.id] })) });
	for (const [source, pcm] of [[dialogue, dialoguePcm], [music, MUSIC]] as const) {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
	}
	return { store, project, dialogue, music };
}

function audioSource(id: string, storageKey: string, pcm: Float32Array) {
	const packet = Buffer.alloc(4 + pcm.byteLength);
	packet.writeUInt32LE(pcm.length);
	for (const [index, sample] of pcm.entries()) packet.writeFloatLE(sample, 4 + index * 4);
	return createAudioSource({ id, storageKey, sampleRate: 48_000, frameCount: pcm.length, channelCount: 1,
		contentSha256: createHash('sha256').update(packet).digest('hex') });
}

async function assertStoredPcm(store: Store, source: AudioSource, expected: Float32Array): Promise<void> {
	const pcm: number[] = [];
	for await (const chunk of store.readSourceChunks(source.storageKey)) {
		assert.ok(chunk.channels[0]);
		pcm.push(...chunk.channels[0]);
	}
	assertPcmSamplesEqual(Float32Array.from(pcm), expected, source.id);
}
