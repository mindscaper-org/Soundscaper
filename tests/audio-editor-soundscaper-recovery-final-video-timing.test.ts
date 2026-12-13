/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { acquireVideoExportTimingIndexes } from '../src/common/editor/controller/export/video-export-timing.ts';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { indexedVideoSourceSeekSeconds, registeredVideoTimingIndex } from '../src/common/editor/video-source-time.ts';
import { videoSourceFrameTime } from '../src/common/editor/video-source-timing-view.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { endEditedMp4TimingProbeMedia, videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

const siblingFixture = videoTimingProbeMedia.find(({ id }) => id === 'vfr-irregular-webm-v1')!;

for (const damage of ['unrelated-metadata', 'missing-final-duration', 'explicit-wrong-final-duration', 'conflicting-timescale',
	'conflicting-source-digest', 'wrong-timing-length', 'conflicting-source-geometry', 'bad-timing-bytes', 'bad-picture-bytes',
	'duplicate-source', 'external-descriptor-only', 'missing-original-digest', 'explicit-wrong-original-digest',
	'missing-original-digest-conflicting-receipt', 'missing-original-digest-bad-timing', 'missing-original-digest-bad-picture',
	'missing-original-digest-external', 'missing-original-digest-duplicate',
	'missing-source-frame-count', 'explicit-wrong-source-frame-count', 'missing-source-frame-count-conflicting-receipt',
	'missing-source-frame-count-bad-timing', 'missing-source-frame-count-bad-picture', 'missing-source-frame-count-external',
	'missing-source-frame-count-duplicate', 'missing-source-frame-count-clip-extent', 'missing-source-frame-count-with-lost-audio',
	'missing-source-frame-count-clip-extent-with-lost-audio', 'missing-final-duration-with-lost-audio', 'missing-original-digest-with-lost-audio',
	'missing-timing-timescale', 'missing-timing-timescale-with-lost-audio', 'explicit-wrong-timing-timescale',
	'missing-timing-timescale-conflicting-receipt', 'missing-timing-timescale-bad-timing', 'missing-timing-timescale-bad-picture',
	'missing-timing-timescale-external', 'missing-timing-timescale-duplicate', 'missing-timing-timescale-clip-extent',
	'missing-picture-rate', 'missing-picture-rate-with-lost-audio', 'explicit-wrong-picture-rate', 'missing-picture-rate-missing-decision',
	'missing-picture-rate-invalid-decision', 'missing-picture-rate-conflicting-receipt', 'missing-picture-rate-bad-timing',
	'missing-picture-rate-bad-picture', 'missing-picture-rate-external', 'missing-picture-rate-duplicate', 'missing-picture-rate-clip-extent',
	'missing-picture-kind', 'missing-picture-kind-with-lost-audio', 'explicit-wrong-picture-kind',
	'missing-picture-kind-and-receipt-fields', 'missing-picture-kind-and-receipt-fields-with-lost-audio',
	'missing-picture-kind-and-receipt-fields-conflicting-timescale',
	'missing-picture-kind-conflicting-receipt', 'missing-picture-kind-bad-timing', 'missing-picture-kind-bad-picture',
	'missing-picture-kind-external', 'missing-picture-kind-duplicate', 'missing-picture-kind-clip-extent',
	'missing-video-codec', 'missing-video-codec-with-lost-audio', 'missing-video-codec-unreported',
	'missing-video-codec-bad-timing', 'missing-video-codec-bad-picture', 'missing-video-codec-external',
	'missing-video-codec-duplicate', 'explicit-wrong-video-codec',
	'missing-timing-byte-length', 'missing-timing-byte-length-with-lost-audio', 'explicit-wrong-timing-byte-length',
	'missing-timing-byte-length-conflicting-receipt', 'missing-timing-byte-length-bad-timing',
	'missing-timing-byte-length-bad-picture', 'missing-timing-byte-length-external', 'missing-timing-byte-length-duplicate'] as const) {
	void test(`A real recovered archive keeps exact final picture timing after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sequence = { id: 'programme', rate: { num: 80, den: 3 } };
		const sampleRate = 48_000;
		const external = damage === 'external-descriptor-only' || damage === 'missing-original-digest-external'
			|| damage === 'missing-source-frame-count-external' || damage === 'missing-timing-timescale-external'
			|| damage === 'missing-picture-rate-external' || damage === 'missing-picture-kind-external'
			|| damage === 'missing-video-codec-external' || damage === 'missing-timing-byte-length-external';
		const entries = await Promise.all([endEditedMp4TimingProbeMedia, siblingFixture].map(async (fixture, index) => {
			const bytes = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([bytes], { type: fixture.file.mimeType });
			const digest = digestBytes(bytes);
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			assert.equal(digest, fixture.sourceSha256);
			assert.equal(probe.timing.finalFrameDurationTicks, fixture.finalFrameDurationTicks);
			const timing = createVideoTimingAssetPublication(digest, probe.timing);
			assert.equal(timing.reference.sha256, fixture.timingSha256);
			const original = createVideoSource({ id: index === 0 ? 'camera-edit' : 'camera-independent', name: fixture.file.name,
				mimeType: fixture.file.mimeType, width: fixture.coded.width, height: fixture.coded.height, sampleRate,
				sampleFrameCount: Number(probe.timing.endTicks) * sampleRate / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, videoCodec: probe.characteristics.videoCodec,
				contentSha256: digest, timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: index === 0 && damage === 'missing-video-codec-unreported'
					? { ...probe.characteristics, videoCodec: null } : probe.characteristics,
			});
			const source = index === 0 && external
				? attachExternalMedia(original, { reference: 'trimmed-camera', byteLength: bytes.byteLength, sha256: digest }, 'video') : original;
			const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: index * 24,
				sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: 8 }, { source, sequence, projectSampleRate: sampleRate });
			await sender.writeMediaAsset(source.storageKey, body);
			await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			return { bytes, source, timing, clip };
		}));
		const target = entries[0]!, sibling = entries[1]!;
		const track = createVideoTrack({ id: 'picture', clipIds: entries.map(({ clip }) => clip.id) });
		const lostAudio = damage.endsWith('-with-lost-audio');
		const pcm = Float32Array.of(-0, 0.125, -0.5, 0.25);
		const audio = createAudioSource({ id: 'damaged-voiceover', sampleRate, frameCount: pcm.length, channelCount: 1 });
		const audioClip = createAudioClip({ id: 'voiceover-clip', sourceId: audio.id, durationFrames: pcm.length });
		const audioTrack = createAudioTrack({ id: 'voiceover', clipIds: [audioClip.id] });
		if (lostAudio) {
			const writer = await sender.beginSourceWrite(audio.storageKey, audio);
			await writer.write([pcm]);
			await writer.commit();
		}
		const project = createSoundscaperProject({ id: 'archive-short-terminal-picture', sampleRate,
			primarySequenceId: sequence.id, sources: [...entries.map(({ source }) => source), ...(lostAudio ? [audio] : [])],
			clips: [...entries.map(({ clip }) => clip), ...(lostAudio ? [audioClip] : [])],
			tracks: [track, ...(lostAudio ? [audioTrack] : [])],
			sequences: [{ ...sequence, trackIds: [track.id, ...(lostAudio ? [audioTrack.id] : [])] }] });
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const targetVideo = exported.manifest.assets.find(({ sourceId }) => sourceId === target.source.id);
		const targetTiming = exported.manifest.assets.find(({ sourceId }) => sourceId === target.timing.reference.storageKey);
		assert.ok(targetVideo && targetTiming);
		assert.equal(targetVideo.encoding === 'external-file-v1', external);
		let archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: { name: string; kind?: string; sourceFrameCount?: number; contentSha256?: string;
				frameRate?: unknown; timingDecision: { rate?: unknown }; videoCodec?: unknown;
				timingAsset: Record<string, unknown> }[];
				metadata: Record<string, unknown>; clips: { sourceInFrame: number }[] };
			const source = raw.sources[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-wrong-final-duration') source.timingAsset.finalFrameDurationTicks = '993';
			else if (damage === 'explicit-wrong-original-digest') source.contentSha256 = sibling.timing.reference.sourceSha256;
			else if (damage === 'explicit-wrong-source-frame-count') source.sourceFrameCount = target.timing.reference.frameCount + 1;
			else if (damage === 'explicit-wrong-timing-timescale') source.timingAsset.timescale = target.timing.reference.timescale - 1;
			else if (damage === 'explicit-wrong-picture-rate') source.frameRate = { num: 13, den: 1 };
			else if (damage === 'explicit-wrong-picture-kind') source.kind = 'audio';
			else if (damage === 'explicit-wrong-video-codec') source.videoCodec = 'vp8';
			else if (damage === 'explicit-wrong-timing-byte-length') source.timingAsset.byteLength = target.timing.reference.byteLength - 8;
			else if (damage.startsWith('missing-timing-byte-length')) {
				delete source.timingAsset.byteLength;
				if (damage === 'missing-timing-byte-length-conflicting-receipt') source.timingAsset.sha256 = sibling.timing.reference.sha256;
				if (damage === 'missing-timing-byte-length-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
			} else if (damage.startsWith('missing-video-codec')) {
				delete source.videoCodec;
				if (damage === 'missing-video-codec-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
			} else if (damage.startsWith('missing-picture-kind')) {
				delete source.kind;
				if (damage.startsWith('missing-picture-kind-and-receipt-fields')) {
					delete source.contentSha256;
					delete source.timingAsset.finalFrameDurationTicks;
				}
				if (damage === 'missing-picture-kind-and-receipt-fields-conflicting-timescale') {
					source.timingAsset.timescale = target.timing.reference.timescale - 1;
				}
				if (damage === 'missing-picture-kind-conflicting-receipt') source.timingAsset.sourceSha256 = sibling.timing.reference.sourceSha256;
				if (damage === 'missing-picture-kind-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
				if (damage === 'missing-picture-kind-clip-extent') raw.clips[0]!.sourceInFrame = 1;
			} else if (damage.startsWith('missing-picture-rate')) {
				delete source.frameRate;
				if (damage === 'missing-picture-rate-missing-decision') delete source.timingDecision.rate;
				if (damage === 'missing-picture-rate-invalid-decision') source.timingDecision.rate = { num: 30, den: 0 };
				if (damage === 'missing-picture-rate-conflicting-receipt') source.timingAsset.sourceSha256 = sibling.timing.reference.sourceSha256;
				if (damage === 'missing-picture-rate-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
				if (damage === 'missing-picture-rate-clip-extent') raw.clips[0]!.sourceInFrame = 1;
			} else if (damage.startsWith('missing-timing-timescale')) {
				delete source.timingAsset.timescale;
				if (damage === 'missing-timing-timescale-conflicting-receipt') source.timingAsset.finalFrameDurationTicks = '993';
				if (damage === 'missing-timing-timescale-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
				if (damage === 'missing-timing-timescale-clip-extent') raw.clips[0]!.sourceInFrame = 1;
			} else if (damage.startsWith('missing-source-frame-count')) {
				delete source.sourceFrameCount;
				if (damage === 'missing-source-frame-count-conflicting-receipt') source.timingAsset.frameCount = target.timing.reference.frameCount + 1;
				if (damage === 'missing-source-frame-count-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
				if (damage === 'missing-source-frame-count-clip-extent' || damage === 'missing-source-frame-count-clip-extent-with-lost-audio') raw.clips[0]!.sourceInFrame = 1;
			} else if (damage.startsWith('missing-original-digest')) {
				delete source.contentSha256;
				if (damage === 'missing-original-digest-conflicting-receipt') source.timingAsset.sourceSha256 = sibling.source.contentSha256;
				if (damage === 'missing-original-digest-duplicate') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
			} else {
				delete source.timingAsset.finalFrameDurationTicks;
				if (damage === 'conflicting-timescale') source.timingAsset.timescale = 29_999;
				if (damage === 'conflicting-source-digest') source.timingAsset.sourceSha256 = sibling.source.contentSha256;
				if (damage === 'wrong-timing-length') source.timingAsset.byteLength = target.timing.reference.byteLength - 8;
				if (damage === 'conflicting-source-geometry') source.sourceFrameCount = target.timing.reference.frameCount - 1;
				if (damage === 'duplicate-source') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
			}
		});
		const badTiming = damage === 'bad-timing-bytes' || damage === 'missing-original-digest-bad-timing'
			|| damage === 'missing-source-frame-count-bad-timing' || damage === 'missing-timing-timescale-bad-timing'
			|| damage === 'missing-picture-rate-bad-timing' || damage === 'missing-picture-kind-bad-timing'
			|| damage === 'missing-video-codec-bad-timing' || damage === 'missing-timing-byte-length-bad-timing';
		if (lostAudio || badTiming || damage === 'bad-picture-bytes' || damage === 'missing-original-digest-bad-picture'
			|| damage === 'missing-source-frame-count-bad-picture' || damage === 'missing-timing-timescale-bad-picture'
			|| damage === 'missing-picture-rate-bad-picture' || damage === 'missing-picture-kind-bad-picture'
			|| damage === 'missing-video-codec-bad-picture' || damage === 'missing-timing-byte-length-bad-picture') {
			const entries = unzipSync(new Uint8Array(await archive.arrayBuffer()));
			const audioAsset = exported.manifest.assets.find(({ sourceId }) => sourceId === audio.id);
			if (lostAudio) assert.equal(audioAsset?.encoding, 'audio-f32le-chunks-v1');
			const corrupt = entries[badTiming ? targetTiming.entry : audioAsset?.entry ?? targetVideo.entry];
			assert.ok(corrupt);
			const offset = badTiming ? 16 : lostAudio ? 4 : 0;
			corrupt[offset] = corrupt[offset]! ^ 1;
			archive = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))]);
		}
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true,
			resolveExternalMedia: () => assert.fail('A descriptor-only camera with incomplete source evidence must stay excluded.') });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		if (lostAudio) {
			assert.equal(await recipient.getSourceMetadata(audio.storageKey), null);
			const changes = recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined;
			assert.ok(changes?.some(({ path, reasonCode }) => path === 'sources[2]' && reasonCode === 'media-unavailable'));
		}
		const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
			assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
			sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: recipient,
			projectDurationFrames: () => 96_000, url: URL,
		});
		context.after(async () => { await visuals.dispose(); });
		for (const source of reopened.sources) {
			assert.ok(source.kind === 'video' && source.timingAsset);
			const original = entries.find(entry => entry.source.id === source.id)!;
			const visual = await visuals.activateVideoSource(source);
			assert.ok(visual?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(visual.mediaUrl)).arrayBuffer()), original.bytes);
			const timingBody = canonicalMediaContentBlob(await recipient.loadMediaAsset(source.timingAsset.storageKey));
			assert.deepEqual(new Uint8Array(await timingBody.arrayBuffer()), original.timing.bytes);
		}
		assert.ok(visuals.getClipVisualData(sibling.clip.id)?.available);
		const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
		const videoInputs = inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId);
		const repairs = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => ['.timingAsset.finalFrameDurationTicks', '.timingAsset.timescale', '.timingAsset.byteLength',
				'.contentSha256', '.sourceFrameCount', '.frameRate', '.kind', '.videoCodec']
				.some(field => path.endsWith(field))) ?? [];
		const repairField = damage === 'missing-picture-kind' || damage === 'missing-picture-kind-with-lost-audio' ? 'kind'
			: damage === 'missing-picture-rate' || damage === 'missing-picture-rate-with-lost-audio' ? 'frameRate'
			: damage === 'missing-video-codec' || damage === 'missing-video-codec-with-lost-audio' ? 'videoCodec'
			: damage === 'missing-timing-byte-length' || damage === 'missing-timing-byte-length-with-lost-audio' ? 'timingAsset.byteLength'
			: damage === 'missing-final-duration' || damage === 'missing-final-duration-with-lost-audio' ? 'timingAsset.finalFrameDurationTicks'
			: damage === 'missing-original-digest' || damage === 'missing-original-digest-with-lost-audio' ? 'contentSha256'
				: damage === 'missing-source-frame-count' || damage === 'missing-source-frame-count-with-lost-audio' ? 'sourceFrameCount'
					: damage === 'missing-timing-timescale' || damage === 'missing-timing-timescale-with-lost-audio' ? 'timingAsset.timescale' : null;
		const repairFields = damage === 'missing-picture-kind-and-receipt-fields' || damage === 'missing-picture-kind-and-receipt-fields-with-lost-audio'
			? ['kind', 'contentSha256', 'timingAsset.finalFrameDurationTicks'] : repairField === null ? [] : [repairField];
		if (damage !== 'unrelated-metadata' && !repairFields.length) {
			assert.deepEqual(reopened.sources, [project.sources[1]]);
			assert.deepEqual(reopened.clips, [project.clips[1]]);
			assert.deepEqual(videoInputs, [sibling.source.id]);
			assert.equal(await recipient.getMediaAssetMetadata(target.timing.reference.storageKey), null);
			assert.deepEqual(repairs, []);
			return;
		}
		assert.ok(visuals.getClipVisualData(target.clip.id)?.available, 'The trimmed MP4 must remain available as a picture');
		assert.deepEqual(reopened.sources, lostAudio ? project.sources.slice(0, 2) : project.sources);
		assert.deepEqual(reopened.clips, lostAudio ? project.clips.slice(0, 2) : project.clips);
		assert.deepEqual(videoInputs, [target.source.id, sibling.source.id]);
		assert.deepEqual(repairs.map(({ path, reasonCode }) => [path, reasonCode]),
			repairFields.map(field => [`sources[0].${field}`, 'data-reset']));
		const reopenedTarget = reopened.sources[0]!;
		assert.equal(registeredVideoTimingIndex(reopenedTarget)?.timescale, target.timing.reference.timescale);
		assert.equal(registeredVideoTimingIndex(reopenedTarget)?.finalFrameDurationTicks, 992n);
		assert.equal(indexedVideoSourceSeekSeconds(reopenedTarget, 0.29), 0.2752);
		const lease = await acquireVideoExportTimingIndexes(reopened, { async loadMediaAsset(key) {
			const stored = await recipient.loadMediaAsset(key);
			return stored ? canonicalMediaContentBlob(stored) : null;
		} }, {
			findSource: (_project, id) => reopened.sources.find(source => source.id === id),
			findClip: (_project, id) => reopened.clips.find(clip => clip.id === id),
		}, { assertCurrent() {} });
		try {
			const mapped = lease.timingBySourceId.get(target.source.id);
			assert.ok(mapped);
			assert.deepEqual(videoSourceFrameTime(mapped, { numerator: 8n, denominator: 1n }), { numerator: 3n, denominator: 10n });
			assert.deepEqual(videoSourceFrameTime(mapped, { numerator: 15n, denominator: 2n }), { numerator: 1063n, denominator: 3750n });
		} finally { lease.release(); }
	});
}
