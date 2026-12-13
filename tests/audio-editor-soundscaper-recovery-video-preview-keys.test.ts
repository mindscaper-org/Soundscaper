/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { indexedVideoSourceSeekSeconds, registeredVideoTimingIndex } from '../src/common/editor/video-source-time.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { endEditedMp4TimingProbeMedia, videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

const siblingFixture = videoTimingProbeMedia.find(({ id }) => id === 'vfr-irregular-webm-v1')!;

for (const damage of ['unrelated-metadata', 'missing-poster-key', 'invalid-thumbnail-key', 'both-keys',
	'bad-timing-body', 'bad-picture-body', 'invalid-geometry', 'duplicate-source', 'external-descriptor-only',
	'missing-storage-key', 'native-missing-storage-key', 'missing-storage-key-and-preview', 'invalid-storage-key',
	'missing-storage-key-bad-timing', 'missing-storage-key-bad-picture', 'missing-storage-key-duplicate', 'missing-storage-key-external'] as const) {
	void test(`A real Recover Copy preserves original picture and placement after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { try { await sender.close(); } finally { await recipient.close(); } });
		const sequence = { id: 'programme', rate: { num: 80, den: 3 } };
		const sampleRate = 48_000;
		const external = damage === 'external-descriptor-only' || damage === 'missing-storage-key-external';
		const nativeRecovery = damage === 'native-missing-storage-key';
		const destination = nativeRecovery ? sender : recipient;
		const entries = await Promise.all([endEditedMp4TimingProbeMedia, siblingFixture].map(async (fixture, index) => {
			const bytes = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([bytes], { type: fixture.file.mimeType });
			const digest = digestBytes(bytes);
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			assert.equal(digest, fixture.sourceSha256);
			const timing = createVideoTimingAssetPublication(digest, probe.timing);
			const original = createVideoSource({ id: index === 0 ? 'camera-main' : 'camera-independent', name: fixture.file.name,
				mimeType: fixture.file.mimeType, width: fixture.coded.width, height: fixture.coded.height, sampleRate,
				sampleFrameCount: Number(probe.timing.endTicks) * sampleRate / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, videoCodec: probe.characteristics.videoCodec,
				contentSha256: digest, timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: probe.characteristics,
			});
			const source = index === 0 && external
				? attachExternalMedia(original, { reference: 'main-camera', byteLength: bytes.length, sha256: digest }, 'video') : original;
			const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 3 + index * 24,
				sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: 8 }, { source, sequence, projectSampleRate: sampleRate });
			await sender.writeMediaAsset(source.storageKey, body);
			await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			return { bytes, source, timing, clip };
		}));
		const [main, sibling] = entries;
		assert.ok(main && sibling);
		const track = createVideoTrack({ id: 'picture', clipIds: entries.map(({ clip }) => clip.id), locked: true });
		const project = createSoundscaperProject({ id: 'recover-video-preview-keys', sampleRate,
			primarySequenceId: sequence.id, sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip),
			tracks: [track], sequences: [{ ...sequence, trackIds: [track.id] }] });
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const mainVideo = exported.manifest.assets.find(({ sourceId }) => sourceId === main.source.id);
		const mainTiming = exported.manifest.assets.find(({ sourceId }) => sourceId === main.timing.reference.storageKey);
		assert.ok(mainVideo && mainTiming);
		assert.equal(mainVideo.encoding === 'external-file-v1', external);
		let damaged = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: Record<string, unknown>[]; metadata: Record<string, unknown> };
			const source = raw.sources[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'invalid-storage-key') source.storageKey = 12;
			else if (damage.startsWith('missing-storage-key')) {
				delete source.storageKey;
				if (damage === 'missing-storage-key-and-preview') source.thumbnailStorageKey = 12;
				if (damage === 'missing-storage-key-duplicate') raw.sources.push({ ...source, name: 'Conflicting camera record' });
			} else {
				if (damage === 'missing-poster-key' || damage === 'both-keys') delete source.posterStorageKey;
				if (damage !== 'missing-poster-key') source.thumbnailStorageKey = 12;
				if (damage === 'invalid-geometry') source.width = 0;
				if (damage === 'duplicate-source') raw.sources.push({ ...source, name: 'Conflicting camera record' });
			}
		});
		const badTiming = damage === 'bad-timing-body' || damage === 'missing-storage-key-bad-timing';
		if (badTiming || damage === 'bad-picture-body' || damage === 'missing-storage-key-bad-picture') {
			const archiveEntries = unzipSync(new Uint8Array(await damaged.arrayBuffer()));
			const media = archiveEntries[(badTiming ? mainTiming : mainVideo).entry];
			assert.ok(media?.length);
			media[0] = media[0]! ^ 1;
			damaged = new Blob([Uint8Array.from(zipSync(archiveEntries, { level: 0 }))]);
		}
		const result = nativeRecovery ? await recoverLocalStorageKey() : await runtime.importScapeProject(damaged, destination, { recover: true,
			resolveExternalMedia: () => assert.fail('A descriptor alone cannot establish the damaged camera original.') });
		const reopened: unknown = await destination.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const fields = damage === 'missing-poster-key' ? ['posterStorageKey'] : damage === 'invalid-thumbnail-key' ? ['thumbnailStorageKey']
			: damage === 'both-keys' ? ['posterStorageKey', 'thumbnailStorageKey']
				: damage === 'missing-storage-key-and-preview' ? ['storageKey', 'thumbnailStorageKey']
					: damage === 'missing-storage-key' || nativeRecovery ? ['storageKey'] : [];
		const keepsMain = damage === 'unrelated-metadata' || fields.length > 0;
		assert.deepEqual(reopened.sources, keepsMain ? project.sources : project.sources.slice(1));
		assert.deepEqual(reopened.clips, keepsMain ? project.clips : project.clips.slice(1));
		assert.equal(reopened.tracks[0]?.locked, true);
		const changes = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => /\.(storageKey|posterStorageKey|thumbnailStorageKey)$/u.test(path)) ?? [];
		assert.deepEqual(changes.map(({ path, reasonCode }) => [path, reasonCode]), fields.map(field => [`sources[0].${field}`, 'data-reset']));
		const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
			assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
			sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: destination,
			projectDurationFrames: () => 96_000, url: URL,
		});
		context.after(async () => { await visuals.dispose(); });
		for (const source of reopened.sources) {
			assert.ok(source.kind === 'video' && source.timingAsset);
			const authored = entries.find(entry => entry.source.id === source.id);
			assert.ok(authored);
			const preview = await visuals.activateVideoSource(source);
			assert.ok(preview?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(preview.mediaUrl)).arrayBuffer()), authored.bytes);
			const timing = canonicalMediaContentBlob(await destination.loadMediaAsset(source.timingAsset.storageKey));
			assert.deepEqual(new Uint8Array(await timing.arrayBuffer()), authored.timing.bytes);
			assert.ok(visuals.getClipVisualData(authored.clip.id)?.available);
		}
		const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
		assert.deepEqual(inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId),
			keepsMain ? [main.source.id, sibling.source.id] : [sibling.source.id]);
		if (keepsMain) {
			assert.equal(registeredVideoTimingIndex(reopened.sources[0])?.finalFrameDurationTicks, 992n);
			assert.equal(indexedVideoSourceSeekSeconds(reopened.sources[0], 0.29), 0.2752);
		}
		if (damage === 'invalid-thumbnail-key') {
			const withPoster = { ...project.sources[0]!, posterStorageKey: 'saved-poster-cache' };
			const original = { ...project, sources: [withPoster, project.sources[1]!] };
			await sender.saveProject(original);
			sender.memory.projects.set(original.id, { ...original, sources: [{ ...withPoster, thumbnailStorageKey: '' }, original.sources[1]!] });
			const libraryRecovery = createSoundscaperProjectRecoveryActions(sender);
			const inspection = await libraryRecovery.inspect(original.id);
			const repaired = await libraryRecovery.recover(inspection, 0);
			const local: unknown = await sender.loadProject(repaired.project.id);
			assert.ok(validateSoundscaperProject(local));
			assert.deepEqual(local.sources, original.sources, 'the valid local poster key survives the thumbnail reset');
			assert.deepEqual(local.clips, original.clips);
			assert.deepEqual(repaired.changes.filter(({ path }) => /StorageKey$/u.test(path)).map(({ path }) => path),
				['sources[0].thumbnailStorageKey']);
		}

		async function recoverLocalStorageKey() {
			await sender.saveProject(project);
			const source: Record<string, unknown> = { ...main!.source };
			delete source.storageKey;
			sender.memory.projects.set(project.id, { ...project, sources: [source, sibling!.source] });
			const recovery = createSoundscaperProjectRecoveryActions(sender);
			const inspection = await recovery.inspect(project.id);
			const recovered = await recovery.recover(inspection, 0);
			return { project: recovered.project, recoveryChanges: recovered.changes };
		}
	});
}
