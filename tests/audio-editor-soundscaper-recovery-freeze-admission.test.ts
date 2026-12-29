/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1, computeAudioTrackFreezeDigestsV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const RATE = 48_000;
const FRAMES = 64;
const TRACKS = 24;
const DAMAGED_TRACK = 11;

for (const damage of ['unrelated-metadata', 'conflicting-body'] as const) {
	void test(`Recover Copy admits verified Freeze owners in one draft after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), recipient);
		context.after(async () => { playback.dispose(); try { await sender.close(); } finally { await recipient.close(); } });
		const live = createFixtureSamples(FRAMES, (frame) => frame === 0 ? -0 : (frame % 23 - 13) / 32);
		const source = createAudioSource({ id: 'authored-dialogue', frameCount: FRAMES, sampleRate: RATE, channelCount: 1, contentSha256: digest(live) });
		const groups = createFixtureArray(TRACKS, (index) => {
			const pcm = live.map(sample => sample * (index + 1) / 32);
			const derived = createAudioSource({ id: `verified-freeze-${String(index)}`, frameCount: FRAMES, sampleRate: RATE,
				channelCount: 1, contentSha256: digest(pcm) });
			const clip = createAudioClip({ id: `dialogue-${String(index)}`, sourceId: source.id, durationFrames: FRAMES,
				timelineStartFrame: index * FRAMES });
			return { pcm, derived, clip, track: createAudioTrack({ id: `track-${String(index)}`, clipIds: [clip.id] }) };
		});
		for (const { descriptor, pcm } of [{ descriptor: source, pcm: live }, ...groups.map(({ derived, pcm }) => ({ descriptor: derived, pcm }))]) {
			const writer = await sender.beginSourceWrite(descriptor.storageKey, descriptor);
			await writer.write([pcm]);
			await writer.commit();
		}
		const base = createSoundscaperProject({ id: 'recovery-freeze-admission', sampleRate: RATE, masterChannels: 1,
			sources: [source, ...groups.map(({ derived }) => derived)], clips: groups.map(({ clip }) => clip),
			tracks: groups.map(({ track }) => track) });
		const freezes = groups.map(({ derived }, index) => {
			const renderStartFrame = index * FRAMES;
			return { schemaVersion: 1, derivedSourceId: derived.id, renderStartFrame, renderFrameCount: FRAMES,
				capturePosition: AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1,
				...computeAudioTrackFreezeDigestsV1({ sampleRate: RATE, renderStartFrame, renderFrameCount: FRAMES,
					track: base.tracks[index], clips: [base.clips[index]], sourceContentIdentities: [{ sourceId: source.id, contentSha256: source.contentSha256 }],
					automationLanes: base.automationLanes, tempoMap: base.tempoMap }) } as const;
		});
		const project = createSoundscaperProject({ ...base, tracks: base.tracks.map((track, index) => ({ ...track, audioFreeze: freezes[index] })) });
		const archive = createSoundscaperScapeNativeRuntime();
		const saved = await archive.exportScapeProject(project, sender);
		assert.ok(saved.blob);
		const damaged = await rewriteScapeProjectDocument(saved.blob, (value: unknown) => {
			const raw = value as { metadata: { year: unknown }; tracks: { audioFreeze: { renderFrameCount: number } }[] };
			raw.metadata.year = 2026;
			if (damage === 'conflicting-body') raw.tracks[DAMAGED_TRACK]!.audioFreeze.renderFrameCount = FRAMES - 1;
		});

		let partialFreezeClones = 0;
		const expectedCount = damage === 'conflicting-body' ? TRACKS - 1 : TRACKS;
		const clone = structuredClone;
		globalThis.structuredClone = function <Value>(value: Value, options?: StructuredSerializeOptions): Value {
			const draft = value as { tracks?: { audioFreeze?: unknown }[] } | null;
			if (draft?.tracks?.length === TRACKS) {
				const present = draft.tracks.filter(track => Object.hasOwn(track, 'audioFreeze')).length;
				if (present > 0 && present < expectedCount) partialFreezeClones += 1;
			}
			return clone(value, options);
		};
		let recovered;
		try { recovered = await archive.importScapeProject(damaged, recipient, { recover: true }); }
		finally { globalThis.structuredClone = clone; }
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.tracks.map(track => track.audioFreeze), freezes.map((freeze, index) =>
			damage === 'conflicting-body' && index === DAMAGED_TRACK ? undefined : freeze));
		assertPcmChannelsEqual(await readCustodyPcm(recipient, source), [live], 'authored PCM and signed zero');
		await playback.prepareProjectForActivation?.(reopened);
		const projection = playback.projectForPlayback(reopened);
		for (const [index, { pcm, derived, track }] of groups.entries()) {
			const refused = damage === 'conflicting-body' && index === DAMAGED_TRACK;
			assert.equal(playback.getFreezeStatus(reopened, track.id), refused ? 'none' : 'fresh');
			assert.equal(projection.requiredAudioSourceIds.includes(derived.id), !refused);
			if (!refused) assertPcmChannelsEqual(await readCustodyPcm(recipient, derived), [pcm], derived.id);
		}
		const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		assert.deepEqual(changes.filter(({ path }) => path.endsWith('.audioFreeze')).map(({ path }) => path),
			damage === 'conflicting-body' ? [`tracks[${String(DAMAGED_TRACK)}].audioFreeze`] : []);
		context.diagnostic(`${String(partialFreezeClones)} cloned drafts with a partial Freeze inventory`);
		assert.ok(partialFreezeClones <= (damage === 'conflicting-body' ? 8 : 0));
	});
}

function digest(pcm: Float32Array): string {
	const audio = new DataView(new ArrayBuffer(4 + pcm.byteLength));
	audio.setUint32(0, pcm.length, true);
	for (const [frame, sample] of pcm.entries()) audio.setFloat32(4 + frame * 4, sample, true);
	return digestBytes(new Uint8Array(audio.buffer));
}
