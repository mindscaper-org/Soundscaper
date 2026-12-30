/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import {
	createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack,
} from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { endEditedMp4TimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { independentlyHashPcm } from './helpers/audio-render-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { isObjectValue } from '../src/common/foundation/object-value.ts';

void test('Recover Copy batches intact picture sources around a damaged descriptor and original', async context => {
	const sender = createSoundscaperEphemeralProjectStore();
	const recipient = createSoundscaperEphemeralProjectStore();
	context.after(async () => { await Promise.all([sender.close(), recipient.close()]); });
	const sampleRate = 48_000;
	const fixture = endEditedMp4TimingProbeMedia;
	const original = Uint8Array.from(fixture.file.buffer);
	const picture = new Blob([original], { type: fixture.file.mimeType });
	const probe = await probeVideoTiming(picture, { probes: [createContainerVideoTimingProbe()] });
	assert.ok(probe.decision === 'timing-asset');
	const digest = digestBytes(original);
	assert.equal(digest, fixture.sourceSha256);
	const timing = createVideoTimingAssetPublication(digest, probe.timing);
	assert.equal(timing.reference.sha256, fixture.timingSha256);
	await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
	const sequence = { id: 'programme', rate: probe.nominalRate };
	const cameras = createFixtureArray(64, (index) => {
		const source = createVideoSource({ id: `camera-${index}`, name: `Camera ${index}`, mimeType: picture.type,
			width: fixture.coded.width, height: fixture.coded.height, sampleRate, sampleFrameCount: 14_400,
			sourceFrameCount: 8, frameRate: probe.nominalRate, videoCodec: probe.characteristics.videoCodec,
			contentSha256: digest, timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
			characteristics: probe.characteristics });
		const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id,
			sequenceStartFrame: index * 8, sequenceFrameCount: 8, sourceInFrame: 0, sourceFrameCount: 8 },
		{ source, sequence, projectSampleRate: sampleRate });
		return { source, clip };
	});
	for (const { source } of cameras) await sender.writeMediaAsset(source.storageKey, picture);
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.25);
	const audio = createAudioSource({ id: 'independent-guide', frameCount: pcm.length, sampleRate, channelCount: 1,
		contentSha256: independentlyHashPcm([pcm], pcm.length) });
	const writer = await sender.beginSourceWrite(audio.storageKey, audio);
	await writer.write([pcm]);
	await writer.commit();
	const audioClip = createAudioClip({ id: 'guide-clip', sourceId: audio.id, durationFrames: pcm.length });
	const track = createVideoTrack({ id: 'picture', clipIds: cameras.map(({ clip }) => clip.id), locked: true });
	const audioTrack = createAudioTrack({ id: 'guide', clipIds: [audioClip.id] });
	const sources = cameras.map(({ source }) => source);
	const project = createSoundscaperProject({ id: 'recover-picture-source-runs', sampleRate,
		primarySequenceId: sequence.id, sources: [...sources.slice(0, 32), audio, ...sources.slice(32)],
		clips: [...cameras.map(({ clip }) => clip), audioClip], tracks: [track, audioTrack],
		sequences: [{ ...sequence, trackIds: [track.id, audioTrack.id] }] });
	const runtime = createSoundscaperScapeNativeRuntime();
	const exported = await runtime.exportScapeProject(project, sender);
	assert.ok(exported.blob);
	const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
		const raw = document as { sources: Record<string, unknown>[] };
		delete raw.sources[19]!.thumbnailStorageKey;
		raw.sources[20]!.width = 0;
	});
	const corruptId = cameras[46]!.source.id;
	const corruptAsset = exported.manifest.assets.find(({ sourceId }) => sourceId === corruptId);
	assert.ok(corruptAsset);
	const contents = unzipSync(new Uint8Array(await edited.arrayBuffer()));
	const corrupted = contents[corruptAsset.entry];
	assert.ok(corrupted?.length);
	corrupted[0] = corrupted[0]! ^ 1;
	const archive = new Blob([Uint8Array.from(zipSync(contents, { level: 0 }))]);
	const omitted = new Set([cameras[20]!.source.id, corruptId]);
	const expectedSources = project.sources.filter(({ id }) => !omitted.has(id));
	const clone = globalThis.structuredClone;
	let partialDrafts = 0;
	const observer = context.mock.method(globalThis, 'structuredClone', <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
		if (isObjectValue(value) && 'id' in value && value.id === project.id
			&& 'sources' in value && Array.isArray(value.sources) && value.sources.length > 0 && value.sources.length < expectedSources.length
			&& 'tracks' in value && Array.isArray(value.tracks) && value.tracks.length === 0) partialDrafts += 1;
		return clone(value, options);
	});
	const recovered = await runtime.importScapeProject(archive, recipient, { recover: true }).finally(() => { observer.mock.restore(); });
	const reopened: unknown = await recipient.loadProject(recovered.project.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.notEqual(reopened.id, project.id);
	assert.deepEqual(reopened.sources, expectedSources);
	assert.deepEqual(reopened.clips, project.clips.filter(({ sourceId }) => !omitted.has(sourceId)));
	assert.equal(reopened.tracks[0]?.locked, true);
	assert.deepEqual(await readCustodyPcm(recipient, audio), [pcm]);
	for (const id of omitted) assert.equal(await recipient.getMediaAssetMetadata(id), null);
	const changes: readonly ProjectRecoveryChange[] = recovered.recoveryChanges ?? [];
	assert.deepEqual(changes.filter(({ path }) => path.startsWith('sources[')).map(({ path, reasonCode }) => [path, reasonCode]),
		[['sources[47]', 'media-unavailable'], ['sources[19].thumbnailStorageKey', 'data-reset'], ['sources[20]', 'data-reset']]);
	const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
	assert.deepEqual(inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId),
		expectedSources.filter(({ kind }) => kind === 'video').map(({ id }) => id));
	const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
		assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
		sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: recipient,
		projectDurationFrames: () => 64 * 14_400, url: URL,
	});
	context.after(async () => { await visuals.dispose(); });
	for (const source of reopened.sources) {
		if (source.kind !== 'video') continue;
		const stored = canonicalMediaContentBlob(await recipient.loadMediaAsset(source.storageKey));
		assert.deepEqual(new Uint8Array(await stored.arrayBuffer()), original);
		if (source.id === cameras[19]!.source.id || source.id === cameras[63]!.source.id) {
			const visual = await visuals.activateVideoSource(source);
			assert.ok(visual?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(visual.mediaUrl)).arrayBuffer()), original);
		}
	}
	const storedTiming = canonicalMediaContentBlob(await recipient.loadMediaAsset(timing.reference.storageKey));
	assert.deepEqual(new Uint8Array(await storedTiming.arrayBuffer()), timing.bytes);
	context.diagnostic(`${partialDrafts} partial source drafts during Recover Copy`);
	assert.ok(partialDrafts <= 24, `cloned ${partialDrafts} partial source drafts`);
});
