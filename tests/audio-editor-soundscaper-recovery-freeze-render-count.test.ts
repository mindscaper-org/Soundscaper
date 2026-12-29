/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1, computeAudioTrackFreezeDigestsV1 } from '../src/common/editor/audio-track-freeze-v21.ts';
import { normalizeAutomationLaneV21 } from '../src/common/editor/automation-lane-v21.ts';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperAudioTrackFreezePlaybackService } from '../src/soundscaper/editor-audio-track-freeze-playback.ts';
import { planFreezeRange } from '../src/soundscaper/editor-audio-track-freeze-render.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'missing-render-count', 'missing-capture-position', 'missing-both-fields',
	'missing-render-origin', 'missing-all-musical-metadata', 'missing-origin-with-changed-musical-anchor',
	'explicit-wrong-position', 'explicit-wrong-range', 'contradictory-render-owner',
	'changed-editable-rack', 'changed-automation', 'changed-render-origin', 'absent-fallback-authority', 'unverified-render', 'unverified-input',
	'missing-count-with-unrelated-metadata', 'missing-count-with-unverified-sibling', 'missing-count-with-changed-rack-and-metadata',
	'missing-count-with-wrong-fallback-and-metadata'] as const) {
	void test(`A real recovered copy reopens the exact verified Freeze after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		const playback = createSoundscaperAudioTrackFreezePlaybackService(createSoundscaperPlaybackProjectService(), recipient);
		context.after(async () => { playback.dispose(); await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const frames = 64;
		const live = createFixtureSamples(frames, (index) => ((index * 17) % 97 - 48) / 64);
		live[0] = -0;
		const render = Float32Array.from(live, value => value / 4);
		const music = new Float32Array(frames).fill(-0.25);
		const source = createAudioSource({ id: 'dialogue', frameCount: frames, sampleRate, channelCount: 1, contentSha256: digest(live) });
		const derived = createAudioSource({ id: 'dialogue-freeze', frameCount: frames, sampleRate, channelCount: 1, contentSha256: digest(render) });
		const sibling = createAudioSource({ id: 'music', frameCount: frames, sampleRate, channelCount: 1, contentSha256: digest(music) });
		for (const [descriptor, pcm] of [[source, live], [derived, render], [sibling, music]] as const) {
			const writer = await sender.beginSourceWrite(descriptor.storageKey, descriptor);
			await writer.write([pcm]);
			await writer.commit();
		}
		const musical = damage === 'missing-all-musical-metadata' || damage === 'missing-origin-with-changed-musical-anchor';
		const first = createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: frames, gain: 0.25,
			...(musical ? { anchor: 'musical', musicalStartBeat: { num: 1, den: 375 } } : { timelineStartFrame: 64 }),
		});
		const second = createAudioClip({ id: 'music-clip', sourceId: sibling.id, durationFrames: frames, timelineStartFrame: 256 });
		const effect = createEffect('lowpass', { id: 'dialogue-filter', params: { frequency: 1_000 } });
		const lane = normalizeAutomationLaneV21({ id: 'dialogue-filter-frequency',
			address: { kind: 'effect', strip: { kind: 'track', id: 'dialogue-track' }, effectId: effect.id, parameterId: 'frequency' },
			timebase: 'absolute-samples', points: [{ id: 'frequency-start', position: 0, value: 1_000 }], segments: [],
		});
		const base = createSoundscaperProject({ id: 'archive-freeze-missing-count', sampleRate, masterChannels: 1,
			sources: [source, derived, sibling], clips: [first, second],
			tracks: [createAudioTrack({ id: 'dialogue-track', clipIds: [first.id], effects: [effect] }), createAudioTrack({ id: 'music-track', clipIds: [second.id] })],
			automationLanes: [lane],
		});
		assert.equal(planFreezeRange(base, 'dialogue-track').renderStartFrame, 64);
		const digests = computeAudioTrackFreezeDigestsV1({ sampleRate, renderStartFrame: 64, renderFrameCount: frames,
			track: base.tracks[0], clips: [base.clips[0]], sourceContentIdentities: [{ sourceId: source.id, contentSha256: source.contentSha256 }],
			automationLanes: base.automationLanes, tempoMap: base.tempoMap,
		});
		const freeze = { schemaVersion: 1, derivedSourceId: derived.id, renderStartFrame: 64, renderFrameCount: frames,
			capturePosition: AUDIO_TRACK_FREEZE_CAPTURE_POSITION_V1, ...digests } as const;
		const project = createSoundscaperProject({ ...base, tracks: [{ ...base.tracks[0]!, audioFreeze: freeze }, base.tracks[1]!] });
		assert.ok(project.featureRequirements.requirements.some(row => row.disposition === 'rendered-fallback' && row.fallback?.sourceId === derived.id));
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const damaged = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: { year: unknown }; tracks: { audioFreeze: Record<string, unknown>; effects: unknown[] }[];
				featureRequirements: { requirements: { fallback?: { sourceId: string; sha256: string } | null }[] };
				clips: { musicalStartBeat: { num: number; den: number } }[];
				automationLanes: { points: { value: number }[] }[] };
			const target = raw.tracks[0]!;
			if (damage.endsWith('metadata')) raw.metadata.year = 2026;
			if (damage === 'unrelated-metadata') return;
			if (damage === 'explicit-wrong-range') target.audioFreeze.renderFrameCount = frames - 1;
			else if (damage === 'explicit-wrong-position') target.audioFreeze.capturePosition = 'post-strip';
			else if (damage === 'missing-capture-position') delete target.audioFreeze.capturePosition;
			else if (damage === 'missing-render-origin') delete target.audioFreeze.renderStartFrame;
			else if (damage === 'missing-origin-with-changed-musical-anchor') {
				delete target.audioFreeze.renderStartFrame;
				raw.clips[0]!.musicalStartBeat = { num: 2, den: 375 };
			} else if (damage === 'missing-both-fields' || damage === 'missing-all-musical-metadata') {
				delete target.audioFreeze.renderFrameCount;
				delete target.audioFreeze.capturePosition;
				if (damage === 'missing-all-musical-metadata') delete target.audioFreeze.renderStartFrame;
			} else {
				delete target.audioFreeze.renderFrameCount;
				if (damage === 'contradictory-render-owner') target.audioFreeze.derivedSourceId = sibling.id;
				if (damage === 'changed-editable-rack' || damage === 'missing-count-with-changed-rack-and-metadata') {
					target.effects = [createEffect('lowpass', { id: effect.id, params: { frequency: 2_000 } })];
				}
				if (damage === 'changed-automation') raw.automationLanes[0]!.points[0]!.value = 1_500;
				if (damage === 'changed-render-origin') target.audioFreeze.renderStartFrame = 65;
				if (damage === 'absent-fallback-authority') raw.featureRequirements.requirements = raw.featureRequirements.requirements
					.filter(requirement => requirement.fallback?.sourceId !== derived.id);
				if (damage === 'missing-count-with-wrong-fallback-and-metadata') {
					const fallback = raw.featureRequirements.requirements.find(row => row.fallback?.sourceId === derived.id)?.fallback;
					assert.ok(fallback);
					fallback.sha256 = 'f'.repeat(64);
				}
				const exactCandidate = { ...raw, tracks: [{ ...target, audioFreeze: { ...target.audioFreeze, renderFrameCount: frames } }, ...raw.tracks.slice(1)] };
				if (damage === 'missing-render-count' || damage === 'unverified-render' || damage === 'unverified-input'
					|| damage === 'missing-count-with-unverified-sibling') assert.ok(validateSoundscaperProject(exactCandidate));
				else assert.throws(() => validateSoundscaperProject(exactCandidate));
			}
		});
		const unavailableSource = damage === 'unverified-input' ? source.id : damage === 'unverified-render' ? derived.id
			: damage === 'missing-count-with-unverified-sibling' ? sibling.id : null;
		const input = unavailableSource ? await rewriteScapeManifest(damaged, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; sha256: string }[] };
			const target = assets.find(({ sourceId }) => sourceId === unavailableSource);
			assert.ok(target);
			target.sha256 = 'f'.repeat(64);
		}) : damaged;
		const imported = await runtime.importScapeProject(input, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const expectedClips = damage === 'unverified-input' ? project.clips.slice(1)
			: damage === 'missing-count-with-unverified-sibling' ? project.clips.slice(0, 1) : damage === 'missing-origin-with-changed-musical-anchor'
				? [{ ...project.clips[0]!, musicalStartBeat: { num: 2, den: 375 } }, project.clips[1]!]
				: project.clips;
		assert.deepEqual(reopened.clips, expectedClips);
		if (unavailableSource !== sibling.id) assert.deepEqual(await readPcm(recipient, sibling.storageKey), [...music]);
		if (damage !== 'unverified-input') assert.deepEqual(await readPcm(recipient, source.storageKey), [...live]);
		const freezeRepairs = (imported.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => /\.audioFreeze\.(?:renderFrameCount|capturePosition|renderStartFrame)$/u.test(path)) ?? [];
		const recoveredCount = damage === 'missing-render-count' || damage === 'missing-count-with-unrelated-metadata'
			|| damage === 'missing-count-with-unverified-sibling';
		const recoverable = damage === 'unrelated-metadata' || recoveredCount
			|| damage === 'missing-capture-position' || damage === 'missing-both-fields'
			|| damage === 'missing-render-origin' || damage === 'missing-all-musical-metadata';
		await playback.prepareProjectForActivation?.(reopened);
		const projection = playback.projectForPlayback(reopened);
		const { clips } = projection.project as { readonly clips: readonly { readonly id: string; readonly sourceId: string }[] };
		assert.equal(clips.find(clip => clip.id === second.id)?.sourceId, unavailableSource === sibling.id ? undefined : sibling.id);
		if (!recoverable) {
			assert.equal(playback.getFreezeStatus(reopened, 'dialogue-track'), 'none');
			assert.equal(reopened.tracks[0]?.audioFreeze, undefined);
			assert.ok(!projection.requiredAudioSourceIds.includes(derived.id));
			assert.equal(clips.find(clip => clip.id === first.id)?.sourceId, damage === 'unverified-input' ? undefined : source.id);
			assert.deepEqual(freezeRepairs, []);
			return;
		}
		assert.equal(playback.getFreezeStatus(reopened, 'dialogue-track'), 'fresh');
		assert.deepEqual(reopened.tracks[0]?.audioFreeze, freeze);
		assert.ok(projection.requiredAudioSourceIds.includes(derived.id));
		assert.ok(clips.some(clip => clip.sourceId === derived.id));
		assert.deepEqual(await readPcm(recipient, derived.storageKey), [...render]);
		assert.deepEqual(reopened.automationLanes, project.automationLanes);
		assert.deepEqual(reopened.mixer, project.mixer);
		assert.deepEqual(reopened.featureRequirements, project.featureRequirements);
		const expectedRepairs = [];
		if (recoveredCount || damage === 'missing-both-fields' || damage === 'missing-all-musical-metadata') {
			expectedRepairs.push(['tracks[0].audioFreeze.renderFrameCount', 'data-reset']);
		}
		if (damage === 'missing-capture-position' || damage === 'missing-both-fields' || damage === 'missing-all-musical-metadata') {
			expectedRepairs.push(['tracks[0].audioFreeze.capturePosition', 'data-reset']);
		}
		if (damage === 'missing-render-origin' || damage === 'missing-all-musical-metadata') {
			expectedRepairs.push(['tracks[0].audioFreeze.renderStartFrame', 'data-reset']);
		}
		assert.deepEqual(freezeRepairs.map(({ path, reasonCode }) => [path, reasonCode]), expectedRepairs);
		const reexported = await runtime.exportScapeProject(reopened, recipient);
		assert.deepEqual(reexported.manifest.assets.find(({ sourceId }) => sourceId === derived.id),
			exported.manifest.assets.find(({ sourceId }) => sourceId === derived.id));
	});
}

function digest(pcm: Float32Array): string {
	const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
	packet.setUint32(0, pcm.length, true);
	for (const [index, sample] of pcm.entries()) packet.setFloat32(4 + index * 4, sample, true);
	return digestBytes(new Uint8Array(packet.buffer));
}

async function readPcm(store: ReturnType<typeof createSoundscaperEphemeralProjectStore>, storageKey: string): Promise<number[]> {
	const pcm: number[] = [];
	for await (const chunk of store.readSourceChunks(storageKey)) pcm.push(...chunk.channels[0]!);
	return pcm;
}
