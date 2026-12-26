/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import type { ExternalMediaResolver } from '../src/common/editor/scape-external-media.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { endEditedMp4TimingProbeMedia, videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

const siblingFixture = videoTimingProbeMedia.find(({ id }) => id === 'vfr-irregular-webm-v1')!;

for (const damage of ['unrelated-metadata', 'absent-video-type', 'explicit-invalid-type', 'competing-clip-owner',
	'contradictory-track-controls', 'unverified-picture', 'external-descriptor', 'absent-video-type-with-metadata',
	'absent-video-type-and-clip-kind', 'absent-video-type-and-clip-kind-with-metadata', 'absent-video-type-and-clip-kind-with-unverified-picture',
] as const) {
	void test(`A real recovered archive keeps exact picture track ownership after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await Promise.all([sender.close(), recipient.close()]); });
		const sampleRate = 48_000;
		const sequence = { id: 'programme', rate: { num: 80, den: 3 } };
		const external = damage === 'external-descriptor';
		const pictures = await Promise.all([endEditedMp4TimingProbeMedia, siblingFixture].map(async (fixture, index) => {
			const bytes = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([bytes], { type: fixture.file.mimeType });
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			const digest = digestBytes(bytes);
			assert.equal(digest, fixture.sourceSha256);
			const timing = createVideoTimingAssetPublication(digest, probe.timing);
			assert.equal(timing.reference.sha256, fixture.timingSha256);
			const managed = createVideoSource({ id: index === 0 ? 'camera-edit' : 'camera-guide', name: fixture.file.name,
				mimeType: fixture.file.mimeType, width: fixture.coded.width, height: fixture.coded.height, sampleRate,
				sampleFrameCount: Number(probe.timing.endTicks) * sampleRate / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, videoCodec: probe.characteristics.videoCodec,
				contentSha256: digest, timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: probe.characteristics });
			const source = index === 0 && external
				? attachExternalMedia(managed, { reference: 'edited-camera', byteLength: bytes.byteLength, sha256: digest }, 'video') : managed;
			const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id,
				sequenceStartFrame: 4 + index * 24, sequenceFrameCount: 6, sourceInFrame: 1, sourceFrameCount: 6 },
			{ source, sequence, projectSampleRate: sampleRate });
			const track = createVideoTrack({ id: `${source.id}-track`, clipIds: [clip.id], locked: index === 0, height: 118 + index });
			await sender.writeMediaAsset(source.storageKey, body);
			await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			return { bytes, source, timing, clip, track };
		}));
		const [target, guide] = pictures;
		assert.ok(target && guide);
		const pcm = Float32Array.of(0.125, -0, -0.5, 0.25);
		const audio = createAudioSource({ id: 'spoken-guide', frameCount: pcm.length, sampleRate, channelCount: 1,
			contentSha256: independentlyHashPcm([pcm], pcm.length) });
		const writer = await sender.beginSourceWrite(audio.storageKey, audio);
		await writer.write([pcm]);
		await writer.commit();
		const audioClip = createAudioClip({ id: 'guide-audio-clip', sourceId: audio.id, durationFrames: pcm.length });
		const audioTrack = createAudioTrack({ id: 'guide-audio-track', clipIds: [audioClip.id] });
		const project = createSoundscaperProject({ id: 'recover-missing-video-track-type', sampleRate,
			primarySequenceId: sequence.id, sources: [...pictures.map(({ source }) => source), audio],
			clips: [...pictures.map(({ clip }) => clip), audioClip], tracks: [...pictures.map(({ track }) => track), audioTrack],
			sequences: [{ ...sequence, trackIds: [target.track.id, guide.track.id, audioTrack.id] }],
			selection: { startFrame: 7_200, endFrame: 18_000, trackIds: [target.track.id], clipIds: [target.clip.id] } });
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { clips: Record<string, unknown>[]; tracks: Record<string, unknown>[]; metadata: Record<string, unknown> };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-invalid-type') raw.tracks[0]!.type = 'future-picture';
			else delete raw.tracks[0]!.type;
			if (damage.endsWith('with-metadata')) raw.metadata.year = 2026;
			if (damage.includes('and-clip-kind')) delete raw.clips[0]!.kind;
			if (damage === 'competing-clip-owner') raw.tracks[1]!.clipIds = [target.clip.id, guide.clip.id];
			if (damage === 'contradictory-track-controls') raw.tracks[0]!.hidden = 'apparently hidden';
		});
		const unverified = damage.endsWith('unverified-picture');
		const archive = unverified ? await rewriteScapeManifest(edited, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; sha256: string }[] };
			const descriptor = assets.find(({ sourceId }) => sourceId === target.source.id);
			assert.ok(descriptor);
			descriptor.sha256 = 'f'.repeat(64);
		}) : edited;
		let externalReads = 0;
		const resolveExternalMedia: ExternalMediaResolver = (_reference, sourceId) => {
			assert.equal(sourceId, target.source.id);
			externalReads += 1;
			return Promise.resolve(new Blob([target.bytes], { type: target.source.mimeType }));
		};
		const result = await runtime.importScapeProject(archive, recipient, { recover: true, resolveExternalMedia });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const repairsType = damage.startsWith('absent-video-type') && !unverified;
		const retainsTrack = damage === 'unrelated-metadata' || repairsType;
		const competingOwner = damage === 'competing-clip-owner';
		const retainsPicture = retainsTrack || competingOwner;
		const tracks = competingOwner ? [{ ...project.tracks[1], clipIds: [target.clip.id, guide.clip.id] }, project.tracks[2]] : project.tracks.slice(1);
		assert.deepEqual(reopened.tracks, retainsTrack ? project.tracks : tracks);
		assert.deepEqual(reopened.clips, retainsPicture ? project.clips : project.clips.slice(1));
		assert.equal(externalReads, Number(external));
		if (retainsTrack) {
			assert.deepEqual(reopened.sources, project.sources);
			assert.deepEqual(reopened.selection, project.selection);
			assert.deepEqual(reopened.sequences, project.sequences);
			assert.deepEqual(reopened.mixer, project.mixer);
		}
		const changes: readonly ProjectRecoveryChange[] = result.recoveryChanges ?? [];
		assert.deepEqual(changes.filter(({ path }) => path.endsWith('.type')).map(({ path, reasonCode }) => [path, reasonCode]),
			repairsType ? [['tracks[0].type', 'data-reset']] : []);
		assert.deepEqual(changes.filter(({ path }) => path === 'clips[0].kind').map(({ reasonCode }) => reasonCode),
			repairsType && damage.includes('and-clip-kind') ? ['data-reset'] : []);
		assert.deepEqual(await readCustodyPcm(recipient, audio), [pcm]);
		const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
		assert.deepEqual(inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId),
			retainsPicture ? [target.source.id, guide.source.id] : [guide.source.id]);
		const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
			assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
			sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: recipient,
			projectDurationFrames: () => 96_000, url: URL,
		});
		context.after(async () => { await visuals.dispose(); });
		for (const original of retainsPicture ? pictures : [guide]) {
			const source: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(({ id }) => id === original.source.id);
			assert.ok(source?.kind === 'video' && source.timingAsset);
			const visual = await visuals.activateVideoSource(source);
			assert.ok(visual?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(visual.mediaUrl)).arrayBuffer()), original.bytes);
			const timing = canonicalMediaContentBlob(await recipient.loadMediaAsset(source.timingAsset.storageKey));
			assert.deepEqual(new Uint8Array(await timing.arrayBuffer()), original.timing.bytes);
		}
	});
}
