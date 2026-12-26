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
import { createSoundscaperProjectRecoveryCopy, inspectSoundscaperProjectRecovery } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { endEditedMp4TimingProbeMedia, videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

const siblingFixture = videoTimingProbeMedia.find(({ id }) => id === 'vfr-irregular-webm-v1')!;

for (const damage of ['missing picture rate', 'missing decision rate', 'missing decision rate with damaged metadata', 'missing decision rate on an untimed source',
	'both rates missing', 'missing decision rate with an invalid picture rate', 'missing decision rate with damaged timing'] as const) {
	void test(`File Recover Project preserves exact local picture rates after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const timed = damage !== 'missing decision rate on an untimed source';
		const fixture = timed ? endEditedMp4TimingProbeMedia : videoTimingProbeMedia[0]!;
		const body = new Blob([Uint8Array.from(fixture.file.buffer)], { type: fixture.file.mimeType });
		const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
		assert.ok(probe.decision === 'timing-asset');
		const timing = createVideoTimingAssetPublication(fixture.sourceSha256, probe.timing);
		assert.equal(timing.reference.sha256, fixture.timingSha256);
		const sampleRate = 48_000;
		const source = createVideoSource({ id: 'camera', mimeType: fixture.file.mimeType, width: fixture.coded.width, height: fixture.coded.height,
			sampleRate, sampleFrameCount: Number(probe.timing.endTicks) * sampleRate / probe.timing.timescale,
			sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, videoCodec: probe.characteristics.videoCodec,
			contentSha256: fixture.sourceSha256,
			...(timed ? { timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate } } : {}),
			characteristics: probe.characteristics });
		const sequence = { id: 'programme', rate: { num: 80, den: 3 }, trackIds: ['picture-track'] };
		const clip = createVideoClip({ id: 'picture', sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 16,
			sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: 8 }, { source, sequence, projectSampleRate: sampleRate });
		const project = createSoundscaperProject({ id: 'local-video-rate-recovery', sampleRate, sources: [source], clips: [clip],
			tracks: [createVideoTrack({ id: 'picture-track', clipIds: [clip.id] })], primarySequenceId: sequence.id, sequences: [sequence] });
		await store.writeMediaAsset(source.storageKey, body);
		const timingBytes = damage === 'missing decision rate with damaged timing' ? new Uint8Array(timing.reference.byteLength) : Uint8Array.from(timing.bytes);
		if (timed) await store.writeMediaAsset(timing.reference.storageKey, new Blob([timingBytes]));
		await store.saveProject(project);
		const saved = project.sources[0];
		assert.ok(saved?.kind === 'video');
		const raw = { ...saved, timingDecision: { ...saved.timingDecision } };
		if (damage === 'missing picture rate' || damage === 'both rates missing') Reflect.deleteProperty(raw, 'frameRate');
		if (damage !== 'missing picture rate') Reflect.deleteProperty(raw.timingDecision, 'rate');
		if (damage === 'missing decision rate with an invalid picture rate') Object.assign(raw, { frameRate: { num: 30, den: 0 } });
		const metadata = damage.endsWith('damaged metadata') ? { ...project.metadata, year: 2026 } : project.metadata;
		const damaged = { ...project, sources: [raw], metadata };
		store.memory.projects.set(project.id, damaged);
		const inspection = await inspectSoundscaperProjectRecovery(store, project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const recovered = await createSoundscaperProjectRecoveryCopy(store, inspection, 0);
		const reopened: unknown = await store.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		const retained = damage === 'missing picture rate' || damage === 'missing decision rate'
			|| damage.endsWith('damaged metadata') || !timed;
		assert.deepEqual(reopened.sources, retained ? project.sources : []);
		assert.deepEqual(reopened.clips, retained ? project.clips : []);
		const expectedPath = damage === 'missing picture rate' ? 'sources[0].frameRate' : 'sources[0].timingDecision.rate';
		assert.deepEqual(recovered.changes.filter(({ path }) => /(?:\.frameRate|\.timingDecision\.rate)$/u.test(path))
			.map(({ path, reasonCode }) => [path, reasonCode]), retained ? [[expectedPath, 'data-reset']] : []);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		if (retained) {
			assert.equal(digestBytes(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(source.storageKey)).arrayBuffer())), fixture.sourceSha256);
			if (timed) assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(timing.reference.storageKey)).arrayBuffer()), timing.bytes);
		}
	});
}

for (const damage of ['intact', 'missing rate', 'both rates missing', 'explicit invalid rate', 'explicit conflicting rate',
	'bad timing receipt', 'bad picture body', 'external descriptor', 'competing source'] as const) {
	void test(`Recover Copy retains only pictures with exact timing authority after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sequence = { id: 'programme', rate: { num: 80, den: 3 } };
		const sampleRate = 48_000;
		const external = damage === 'external descriptor';
		const entries = await Promise.all([endEditedMp4TimingProbeMedia, siblingFixture].map(async (fixture, index) => {
			const bytes = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([bytes], { type: fixture.file.mimeType });
			const digest = digestBytes(bytes);
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			assert.equal(digest, fixture.sourceSha256);
			const timing = createVideoTimingAssetPublication(digest, probe.timing);
			assert.equal(timing.reference.sha256, fixture.timingSha256);
			const original = createVideoSource({ id: index === 0 ? 'camera-edit' : 'camera-independent', name: fixture.file.name,
				mimeType: fixture.file.mimeType, width: fixture.coded.width, height: fixture.coded.height, sampleRate,
				sampleFrameCount: Number(probe.timing.endTicks) * sampleRate / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, videoCodec: probe.characteristics.videoCodec,
				contentSha256: digest, timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: probe.characteristics,
			});
			const source = index === 0 && external
				? attachExternalMedia(original, { reference: 'trimmed-camera', byteLength: bytes.byteLength, sha256: digest }, 'video') : original;
			const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: index * 24,
				sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: 8 }, { source, sequence, projectSampleRate: sampleRate });
			await sender.writeMediaAsset(source.storageKey, body);
			await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			return { bytes, source, timing, clip };
		}));
		const [target, sibling] = entries;
		assert.ok(target && sibling);
		const track = createVideoTrack({ id: 'picture', clipIds: entries.map(({ clip }) => clip.id) });
		const project = createSoundscaperProject({ id: 'archive-missing-video-decision-rate', sampleRate,
			primarySequenceId: sequence.id, sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip),
			tracks: [track], sequences: [{ ...sequence, trackIds: [track.id] }] });
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		let archive = exported.blob;
		if (damage !== 'intact') archive = await rewriteScapeProjectDocument(archive, (document: unknown) => {
			const raw = document as { sources: { name: string; frameRate?: unknown; timingDecision: { rate?: unknown } }[] };
			const source = raw.sources[0]!;
			if (damage === 'explicit invalid rate') source.timingDecision.rate = { num: 30, den: 0 };
			else if (damage === 'explicit conflicting rate') source.timingDecision.rate = { num: 13, den: 1 };
			else delete source.timingDecision.rate;
			if (damage === 'both rates missing') delete source.frameRate;
			if (damage === 'competing source') raw.sources.push({ ...source, name: 'Conflicting picture owner' });
		});
		if (damage === 'bad timing receipt' || damage === 'bad picture body') {
			const corruptId = damage === 'bad timing receipt' ? target.timing.reference.storageKey : target.source.id;
			const descriptor = exported.manifest.assets.find(({ sourceId }) => sourceId === corruptId);
			assert.ok(descriptor);
			const bodies = unzipSync(new Uint8Array(await archive.arrayBuffer()));
			const bytes = bodies[descriptor.entry];
			assert.ok(bytes && bytes.length);
			bytes[0] = bytes[0]! ^ 1;
			archive = new Blob([Uint8Array.from(zipSync(bodies, { level: 0 }))]);
		}
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true,
			resolveExternalMedia: () => assert.fail('Descriptor-only picture must stay excluded.') });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		const keepTarget = damage === 'intact' || damage === 'missing rate';
		assert.deepEqual(reopened.sources, keepTarget ? project.sources : [project.sources[1]],
			'The original picture is recoverable from an intact canonical rate and verified managed timing.');
		assert.deepEqual(reopened.clips, keepTarget ? project.clips : [project.clips[1]]);
		assert.equal(reopened.id === project.id, damage === 'intact');
		const changes: readonly ProjectRecoveryChange[] = recovered.recoveryChanges ?? [];
		assert.deepEqual(changes.filter(({ path }) => path.endsWith('.timingDecision.rate')).map(({ path, reasonCode }) => [path, reasonCode]),
			damage === 'missing rate' ? [['sources[0].timingDecision.rate', 'data-reset']] : []);
		const plan: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
		assert.deepEqual(plan.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId),
			keepTarget ? [target.source.id, sibling.source.id] : [sibling.source.id]);
		const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
			assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
			sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: recipient,
			projectDurationFrames: () => 96_000, url: URL,
		});
		context.after(async () => { await visuals.dispose(); });
		for (const original of keepTarget ? entries : [sibling]) {
			const source: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(({ id }) => id === original.source.id);
			assert.ok(source?.kind === 'video' && source.timingAsset);
			const visual = await visuals.activateVideoSource(source);
			assert.ok(visual?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(visual.mediaUrl)).arrayBuffer()), original.bytes);
			const timing = canonicalMediaContentBlob(await recipient.loadMediaAsset(source.timingAsset.storageKey));
			assert.deepEqual(new Uint8Array(await timing.arrayBuffer()), original.timing.bytes);
			if (original === target) {
				assert.equal(registeredVideoTimingIndex(source)?.finalFrameDurationTicks, 992n);
				assert.equal(indexedVideoSourceSeekSeconds(source, 0.29), 0.2752);
			}
		}
		if (!keepTarget) assert.equal(await recipient.getMediaAssetMetadata(target.timing.reference.storageKey), null);
	});
}
