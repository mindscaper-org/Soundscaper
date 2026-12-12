/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { normalizeVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { readSoundscaperRecoveryAvailableMediaSources } from '../src/soundscaper/editor-project-recovery-media.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'start-timecode', 'timing-body', 'source-geometry', 'reported-codec'] as const) {
	void test(`A recovered camera retains its exact visual media after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const bytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const digest = digestBytes(bytes);
		const body = new Blob([bytes], { type: 'video/webm' });
		const timing = createVideoTimingAssetPublication(digest, { timescale: 4, presentationTicks: [0n, 1n, 2n, 3n], finalFrameDurationTicks: 1n });
		const rate = { num: 4, den: 1 };
		const makeSource = (id: string, exact: boolean) => createVideoSource({
			id, name: `${id}.webm`, sampleRate: 48_000, mimeType: 'video/webm', width: 1280, height: 720,
			sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: rate, videoCodec: 'vp9', contentSha256: digest,
			characteristics: { backend: 'ffmpeg', codedWidth: 1280, codedHeight: 720, videoCodec: 'vp9',
				colour: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'smpte170m', range: 'limited' },
				startTimecode: { negative: false, hours: 2, minutes: 0, seconds: 1, frames: 3, dropFrame: false } },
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
		const inspected = await recovery.inspect(project.id);
		assert.equal(inspected.candidates[0]?.status, 'repairable');
		const result = await recovery.recover(inspected, 0);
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
		const timecodeReports = result.changes.filter(({ path }) => path.endsWith('.characteristics.startTimecode'));
		if (damage === 'timing-body' || damage === 'source-geometry' || damage === 'reported-codec') {
			assert.deepEqual(reopened.clips, [clips[1]]);
			assert.deepEqual(reopened.sources, [project.sources[1]]);
			assert.deepEqual(videoInputs, [sibling.id]);
			assert.deepEqual(timecodeReports, []);
			return;
		}
		assert.ok(visuals.getClipVisualData(clips[0]!.id)?.available);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.sources, damage === 'start-timecode' ? [{ ...adoptedMain,
			characteristics: { ...reported, startTimecode: null } }, project.sources[1]] : project.sources);
		assert.deepEqual(videoInputs, [main.id, sibling.id]);
		assert.deepEqual(timecodeReports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'start-timecode'
			? [['sources[0].characteristics.startTimecode', 'data-reset']] : []);
	});
}

for (const externalMedia of [false, true]) {
	void test(`Scape start timecode repair requires the original body, externalMedia=${String(externalMedia)}`, async context => {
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
			const raw = document as { sources: { characteristics: { startTimecode: { frames: number } } }[] };
			raw.sources[0]!.characteristics.startTimecode.frames = 4;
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
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await recipient.loadMediaAsset(retained.storageKey)).arrayBuffer()), bytes);
	});
}
