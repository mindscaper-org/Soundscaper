/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { normalizeVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { unequalAvPreviewFixture } from './helpers/unequal-av-preview-fixture.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['missing audio codec', 'missing both codecs', 'missing audio codec and unrelated metadata',
	'missing audio codec and unselected stream', 'missing audio codec and changed original', 'conflicting audio codec'] as const) {
	void test(`File Recover Project respects the selected camera audio stream after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const body = unequalAvPreviewFixture(2);
		const bytes = new Uint8Array(await body.arrayBuffer());
		const contentSha256 = digestBytes(bytes);
		const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
		assert.ok(probe.decision === 'timing-asset');
		const stream = probe.characteristics.audioStreams?.[0];
		assert.ok(stream?.codec === 'aac');
		const selected = damage !== 'missing audio codec and unselected stream';
		const timing = createVideoTimingAssetPublication(contentSha256, probe.timing);
		const sampleRate = 48_000;
		const source = createVideoSource({ id: 'camera-with-audio', mimeType: body.type, width: 64, height: 32, sampleRate,
			sampleFrameCount: 96_000, sourceFrameCount: 60, frameRate: probe.nominalRate, contentSha256, videoCodec: 'h264',
			hasAudio: true, audioCodec: stream.codec, timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
			characteristics: { ...probe.characteristics, extractedAudioStreamIndex: selected ? stream.index : null } });
		const sequence = { id: 'programme', rate: probe.nominalRate, trackIds: ['picture-track'] };
		const clip = createVideoClip({ id: 'picture', sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: 12,
			sequenceFrameCount: 24, sourceInFrame: 2, sourceFrameCount: 24 }, { source, sequence, projectSampleRate: sampleRate });
		const project = createSoundscaperProject({ id: 'camera-audio-codec-recovery', sampleRate, sources: [source], clips: [clip],
			tracks: [createVideoTrack({ id: 'picture-track', clipIds: [clip.id] })], sequences: [sequence], primarySequenceId: sequence.id });
		const wroteOriginal = damage !== 'missing audio codec and changed original';
		await store.writeMediaAsset(source.storageKey, wroteOriginal ? body : new Blob([new Uint8Array(body.size)], { type: body.type }));
		await store.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
		await store.saveProject(project);
		const raw = { ...project.sources[0] };
		if (damage === 'conflicting audio codec') Object.assign(raw, { audioCodec: 'opus' });
		else Reflect.deleteProperty(raw, 'audioCodec');
		if (damage === 'missing both codecs') Reflect.deleteProperty(raw, 'videoCodec');
		const damaged = { ...project, sources: [raw], metadata: damage.endsWith('unrelated metadata') ? { damaged: true } : project.metadata };
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recovery.inspect(project.id);
		const copy = await recovery.recover(inspection, 0);
		const reopened: unknown = await store.loadProject(copy.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		const retained = selected && wroteOriginal && damage !== 'conflicting audio codec';
		assert.deepEqual(reopened.sources, retained ? project.sources : []);
		assert.deepEqual(reopened.clips, retained ? project.clips : []);
		const codecReports = copy.changes.filter(({ path }) => /^sources\[0\]\.(audioCodec|videoCodec)$/u.test(path));
		assert.deepEqual(codecReports.map(({ path, reasonCode }) => [path, reasonCode]), retained
			? [...(damage === 'missing both codecs' ? [['sources[0].videoCodec', 'data-reset']] : []), ['sources[0].audioCodec', 'data-reset']]
			: []);
		if (retained) assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(source.storageKey)).arrayBuffer()), bytes);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
	});
}

for (const damage of ['unrelated-metadata', 'start-timecode', 'start-timecode-and-preview', 'timing-body', 'source-geometry', 'reported-codec'] as const) {
	void test(`A recovered camera retains its exact visual media after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const digest = digestBytes(bytes);
		const body = new Blob([bytes], { type: 'video/webm' });
		const timing = createVideoTimingAssetPublication(digest, { timescale: 4, presentationTicks: [0n, 1n, 2n, 3n], finalFrameDurationTicks: 1n });
		const rate = { num: 4, den: 1 };
		const audioStreams = damage === 'start-timecode' ? createFixtureArray(64, (index) => ({
			index, codec: 'opus', channelCount: 2, sampleRate: 48_000, language: 'eng',
		})) : null;
		const makeSource = (id: string, exact: boolean) => createVideoSource({
			id, name: `${id}.webm`, sampleRate: 48_000, mimeType: 'video/webm', width: 1280, height: 720,
			sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: rate, videoCodec: 'vp9', contentSha256: digest,
			characteristics: { backend: 'ffmpeg', codedWidth: 1280, codedHeight: 720, videoCodec: 'vp9',
				colour: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'smpte170m', range: 'limited' },
				startTimecode: { negative: false, hours: 2, minutes: 0, seconds: 1, frames: 3, dropFrame: false },
				audioStreams: exact ? null : audioStreams },
			...(exact ? { timingAsset: timing.reference, timingDecision: { mode: 'exact', rate } } : {}),
		});
		const main = makeSource('camera-a', true);
		const sibling = makeSource('camera-b', false);
		const sources = [main, sibling];
		const sequence = { id: 'main', rate };
		const clips = sources.map((source, index) => createVideoClip({
			id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id, sequenceStartFrame: index * 4,
			sequenceFrameCount: 3, sourceInFrame: 1, sourceFrameCount: 3,
		}, { source, sequence, projectSampleRate: 48_000 }));
		const track = createVideoTrack({ id: 'picture', clipIds: clips.map(({ id }) => id) });
		const project = createSoundscaperProject({ id: 'camera-timecode-recovery', primarySequenceId: sequence.id,
			sources, clips, tracks: [track], sequences: [{ ...sequence, trackIds: [track.id] }] });
		const adoptedMain = project.sources[0];
		assert.ok(adoptedMain?.kind === 'video');
		const reported = normalizeVideoSourceCharacteristics(adoptedMain.characteristics, { rate });
		assert.equal(reported.startTimecode?.frames, 3);
		for (const source of sources) await store.writeMediaAsset(source.storageKey, body);
		const timingBytes = Uint8Array.from(timing.bytes);
		await store.writeMediaAsset(timing.reference.storageKey,
			new Blob([damage === 'timing-body' ? new Uint8Array(timingBytes.length) : timingBytes]));
		const broken = { ...adoptedMain, ...(damage === 'source-geometry' ? { width: 0 } : {}),
			...(damage === 'start-timecode-and-preview' ? { posterStorageKey: 'saved-poster-cache', thumbnailStorageKey: 7 } : {}),
			characteristics: { ...reported, startTimecode: { ...reported.startTimecode, frames: 4 },
				...(damage === 'reported-codec' ? { videoCodec: 'vp8' } : {}) } };
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, sources: [broken, project.sources[1]!] };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		assert.deepEqual(await readSoundscaperRecoveryAvailableMediaSources(store, damaged), new Set(damage === 'timing-body'
			? [sibling.id] : sources.map(({ id }) => id)));
		const recovery = createSoundscaperProjectRecoveryActions(store);
		let reportedStreamsRead = 0;
		const freeze = Object.freeze;
		const observed = context.mock.method(Object, 'freeze', (value: unknown) => {
			if (value && typeof value === 'object' && 'codec' in value && value.codec === 'opus' && 'language' in value
				&& new Error().stack?.includes('at repairSoundscaperRecoveryVideoTimecode')) reportedStreamsRead += 1;
			return freeze(value);
		});
		let result: Awaited<ReturnType<typeof recovery.recover>>;
		try {
			const inspected = await recovery.inspect(project.id);
			assert.equal(inspected.candidates[0]?.status, 'repairable');
			result = await recovery.recover(inspected, 0);
		} finally { observed.mock.restore(); }
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
			assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
			sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store,
			projectDurationFrames: () => 96_000, url: URL,
		});
		context.after(async () => { await visuals.dispose(); });
		for (const source of reopened.sources) {
			assert.ok(source.kind === 'video');
			const visual = await visuals.activateVideoSource(source);
			assert.ok(visual?.mediaUrl);
			const media = await fetch(visual.mediaUrl);
			assert.deepEqual(new Uint8Array(await media.arrayBuffer()), bytes);
			assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await store.loadMediaAsset(source.storageKey)).arrayBuffer()), bytes);
		}
		const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
		const videoInputs = inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId);
		assert.ok(visuals.getClipVisualData(clips[1]!.id)?.available);
		const sourceReports = result.changes.filter(({ path }) => /(?:\.characteristics\.startTimecode|\.thumbnailStorageKey)$/u.test(path));
		if (damage === 'timing-body' || damage === 'source-geometry' || damage === 'reported-codec') {
			assert.deepEqual(reopened.clips, [clips[1]]);
			assert.deepEqual(reopened.sources, [project.sources[1]]);
			assert.deepEqual(videoInputs, [sibling.id]);
			assert.deepEqual(sourceReports, []);
			return;
		}
		assert.ok(visuals.getClipVisualData(clips[0]!.id)?.available);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.sources, damage === 'unrelated-metadata' ? project.sources : [{ ...adoptedMain,
			characteristics: { ...reported, startTimecode: null },
			...(damage === 'start-timecode-and-preview' ? { posterStorageKey: 'saved-poster-cache' } : {}),
		}, project.sources[1]]);
		assert.deepEqual(videoInputs, [main.id, sibling.id]);
		const expectedFields = damage === 'unrelated-metadata' ? [] : ['characteristics.startTimecode'];
		if (damage === 'start-timecode-and-preview') expectedFields.push('thumbnailStorageKey');
		assert.deepEqual(sourceReports.map(({ path, reasonCode }) => [path, reasonCode]),
			expectedFields.map(field => [`sources[0].${field}`, 'data-reset']));
		if (audioStreams) {
			context.diagnostic(`${reportedStreamsRead} reported audio streams normalized while checking the healthy timecodes`);
			assert.equal(reportedStreamsRead, 0);
		}
	});
}

for (const [externalMedia, damagedPreview] of [[false, false], [true, false], [false, true], [true, true]] as const) {
	void test(`Scape start timecode repair requires the original body, externalMedia=${String(externalMedia)}, damagedPreview=${String(damagedPreview)}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); await recipient.close(); });
		const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const digest = digestBytes(bytes);
		const rate = { num: 4, den: 1 };
		const timing = createVideoTimingAssetPublication(digest, { timescale: 4, presentationTicks: [0n, 1n, 2n, 3n], finalFrameDurationTicks: 1n });
		const source = attachExternalMedia(createVideoSource({
			id: 'camera', mimeType: 'video/webm', width: 1280, height: 720, sampleFrameCount: 48_000,
			sourceFrameCount: 4, frameRate: rate, videoCodec: 'vp9', contentSha256: digest,
			timingAsset: timing.reference, timingDecision: { mode: 'exact', rate },
			characteristics: { backend: 'ffmpeg', startTimecode: { negative: false, hours: 2, minutes: 0, seconds: 1, frames: 3, dropFrame: false } },
		}), { reference: 'selected-camera', byteLength: bytes.length, sha256: digest }, 'video');
		const sequence = { id: 'main', rate };
		const clip = createVideoClip({ id: 'camera-clip', sourceId: source.id, sequenceId: sequence.id,
			sequenceStartFrame: 0, sequenceFrameCount: 4, sourceInFrame: 0, sourceFrameCount: 4 },
		{ source, sequence, projectSampleRate: 48_000 });
		const track = createVideoTrack({ id: 'picture', clipIds: [clip.id] });
		const project = createSoundscaperProject({ id: 'timecode-archive', primarySequenceId: sequence.id,
			sources: [source], clips: [clip], tracks: [track], sequences: [{ ...sequence, trackIds: [track.id] }] });
		await store.writeMediaAsset(source.storageKey, new Blob([bytes], { type: 'video/webm' }));
		await store.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, store, { externalMedia });
		assert.ok(exported.blob);
		assert.equal(exported.manifest.assets.find(({ sourceId }) => sourceId === source.id)?.encoding === 'external-file-v1', externalMedia);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { sources: { characteristics: { startTimecode: { frames: number } };
				posterStorageKey?: unknown; thumbnailStorageKey?: unknown }[] };
			const saved = raw.sources[0]!;
			saved.characteristics.startTimecode.frames = 4;
			if (damagedPreview) {
				delete saved.posterStorageKey;
				saved.thumbnailStorageKey = 7;
			}
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true,
			resolveExternalMedia: () => assert.fail('The unverified camera must not enter recovered import.') });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		if (externalMedia) { assert.deepEqual(reopened.sources, []); assert.deepEqual(reopened.clips, []); return; }
		assert.deepEqual(reopened.clips, project.clips);
		const retained = reopened.sources[0];
		assert.ok(retained?.kind === 'video');
		assert.equal(normalizeVideoSourceCharacteristics(retained.characteristics, { rate }).startTimecode, null);
		assert.deepEqual(retained.timingAsset, timing.reference);
		assert.equal(retained.posterStorageKey, null);
		assert.equal(retained.thumbnailStorageKey, null);
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await recipient.loadMediaAsset(retained.storageKey)).arrayBuffer()), bytes);
		const clock = canonicalMediaContentBlob(await recipient.loadMediaAsset(timing.reference.storageKey));
		assert.deepEqual(new Uint8Array(await clock.arrayBuffer()), timing.bytes);
		const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		const fields = ['characteristics.startTimecode', ...(damagedPreview ? ['posterStorageKey', 'thumbnailStorageKey'] : [])];
		assert.deepEqual(changes.filter(({ path }) => /(?:\.characteristics\.startTimecode|\.posterStorageKey|\.thumbnailStorageKey)$/u.test(path))
			.map(({ path, reasonCode }) => [path, reasonCode]), fields.map(field => [`sources[0].${field}`, 'data-reset']));
	});
}
