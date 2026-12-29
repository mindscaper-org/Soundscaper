/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { createProjectVisualService } from '../src/common/editor/controller/document/project-visual-service.ts';
import { attachExternalMedia } from '../src/common/editor/desktop-external-media.ts';
import { createAudioClip, createAudioSource, createAudioTrack, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { createVideoExportPlan } from '../src/common/editor/video-export.js';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const SAMPLE_RATE = 48_000;
const PCM = createFixtureSamples(12_000, (index) => index === 0 ? -0 : (index % 23 - 11) / 32);

for (const damage of ['unrelated-metadata', 'missing-sequence', 'explicit-other-sequence', 'competing-track', 'competing-sequence',
	'damaged-clock', 'invalid-picture-extent', 'bad-original-digest', 'external-descriptor-only', 'missing-kind', 'explicit-other-kind',
	'missing-kind-competing-track', 'missing-kind-wrong-source', 'missing-kind-no-sequence', 'missing-kind-external-body',
	'missing-kind-no-sequence-competing-track', 'missing-kind-no-sequence-external-body',
	'mixed-missing-sequence', 'mixed-missing-kind', 'mixed-missing-both', 'mixed-competing-track', 'mixed-duplicate-clip',
	'missing-ownership-and-metadata', 'missing-ownership-with-damaged-clock', 'scaled-missing-kind',
	'missing-picture-title', 'missing-picture-title-competing-track', 'missing-picture-title-invalid-extent',
	'missing-picture-title-bad-digest', 'missing-picture-title-external-body', 'invalid-picture-title',
	'independent-repair-competing-track', 'independent-repair-invalid-picture-extent'] as const) {
	void test(`A real Recover Copy retains an exact secondary-picture group after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const granular = damage === 'missing-ownership-and-metadata' || damage === 'missing-ownership-with-damaged-clock';
		const controllerFixture = granular || damage === 'missing-picture-title' ? await audioRenderCustody(context) : null;
		const recipient = controllerFixture?.store ?? createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); if (!controllerFixture) await recipient.close(); });
		const external = damage.endsWith('external-body') || damage === 'external-descriptor-only';
		const mixed = damage.startsWith('mixed-');
		const independentRepair = damage.startsWith('independent-repair-');
		const scaled = damage === 'scaled-missing-kind';
		const sequences = [{ id: 'programme', rate: { num: 25, den: 1 } }, { id: 'alternate', rate: { num: 4, den: 1 } }];
		const pictures = await Promise.all(videoTimingProbeMedia.map(async (fixture, index) => {
			const bytes = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([bytes], { type: fixture.file.mimeType });
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			const timing = createVideoTimingAssetPublication(fixture.sourceSha256, probe.timing);
			const original = createVideoSource({ id: fixture.id, name: fixture.file.name, mimeType: fixture.file.mimeType,
				width: fixture.coded.width, height: fixture.coded.height, sampleRate: SAMPLE_RATE,
				sampleFrameCount: Number(probe.timing.endTicks) * SAMPLE_RATE / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, contentSha256: fixture.sourceSha256,
				timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: probe.characteristics, videoCodec: probe.characteristics.videoCodec,
			});
			const source = index === 1 && external ? attachExternalMedia(original,
				{ reference: 'alternate-original', byteLength: bytes.byteLength, sha256: fixture.sourceSha256 }, 'video') : original;
			const sequence = sequences[index]!;
			const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id,
				sequenceStartFrame: index, sequenceFrameCount: 1, sourceInFrame: index, sourceFrameCount: 1,
				...(damage.includes('picture-title') ? { title: fixture.file.name } : {}),
				avLinkId: index === 1 ? 'alternate-sync' : null,
			}, { source, sequence, projectSampleRate: SAMPLE_RATE });
			const track = createVideoTrack({ id: `${source.id}-track`, clipIds: [clip.id], laneGroupId: index === 1 ? 'alternate-av' : null });
			await sender.writeMediaAsset(source.storageKey, body);
			await sender.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			return { source, clip, track, timing, bytes };
		}));
		const [primary, alternate] = pictures;
		assert.ok(primary && alternate);
		const speech = createAudioSource({ id: 'alternate-dialogue', sampleRate: SAMPLE_RATE, frameCount: PCM.length, channelCount: 1 });
		const writer = await sender.beginSourceWrite(speech.storageKey, speech);
		await writer.write([PCM]);
		await writer.commit();
		const dialogue = createAudioClip({ id: 'dialogue-clip', sourceId: speech.id, timelineStartFrame: 12_000,
			durationFrames: 12_000, avLinkId: 'alternate-sync' });
		const audio = createAudioTrack({ id: 'dialogue-track', clipIds: [dialogue.id], laneGroupId: 'alternate-av' });
		const guide = createAudioSource({ id: 'unrelated-guide', sampleRate: SAMPLE_RATE, frameCount: PCM.length, channelCount: 1 });
		const guides = createFixtureArray(scaled ? 96 : Number(mixed), (index) => {
			const clip = createAudioClip({ id: `guide-clip-${String(index)}`, sourceId: guide.id, durationFrames: PCM.length });
			return { clip, track: createAudioTrack({ id: `guide-track-${String(index)}`, clipIds: [clip.id] }) };
		});
		const guidePcm = PCM.map(sample => sample * -0.5);
		if (guides.length) {
			const guideWriter = await sender.beginSourceWrite(guide.storageKey, guide);
			await guideWriter.write([guidePcm]);
			await guideWriter.commit();
		}
		let project = createSoundscaperProject({ id: 'missing-secondary-picture-sequence', sampleRate: SAMPLE_RATE, metadata: { artist: 'Dialogue archive' },
			primarySequenceId: sequences[0]!.id, sources: [...(guides.length ? [guide] : []), primary.source, alternate.source, speech],
			clips: [...guides.map(({ clip }) => clip), primary.clip, alternate.clip, dialogue],
			tracks: [...guides.map(({ track }) => track), primary.track, alternate.track, audio],
			sequences: [{ ...sequences[0], trackIds: [...guides.map(({ track }) => track.id), primary.track.id] },
				{ ...sequences[1], trackIds: [alternate.track.id, audio.id] }],
		});
		if (damage === 'missing-ownership-and-metadata') project = applySoundscaperProjectCommand(project, {
			type: 'project/snapshot-create', id: 'intact-arrangement', name: 'Intact arrangement', createdAt: '2026-03-05T00:00:00.000Z',
		});
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender, { externalMedia: external });
		assert.ok(exported.blob);
		const edited = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { clips: Record<string, unknown>[]; metadata: Record<string, unknown>;
				sequences: { trackIds: string[]; rate: unknown }[]; tracks: { clipIds: string[] }[]; sources: Record<string, unknown>[] };
			const picture = raw.clips[guides.length + 1]!;
			if (independentRepair) delete raw.clips[guides.length]!.kind;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (granular) { raw.metadata.year = 2026; delete picture.kind; delete picture.sequenceId; }
			else if (damage === 'invalid-picture-title') picture.title = 0;
			else if (damage.startsWith('missing-picture-title')) delete picture.title;
			else if (damage === 'explicit-other-kind') picture.kind = 'audio';
			else if (damage.startsWith('missing-kind') || damage === 'mixed-missing-kind' || damage === 'mixed-missing-both' || scaled) delete picture.kind;
			else if (damage === 'explicit-other-sequence') picture.sequenceId = sequences[0]!.id;
			else delete picture.sequenceId;
			if (damage.endsWith('competing-track') && !mixed) raw.tracks[0]!.clipIds.push(alternate.clip.id);
			if (damage === 'mixed-competing-track') raw.tracks[1]!.clipIds.push(alternate.clip.id);
			if (damage === 'mixed-duplicate-clip') raw.clips[0]!.id = alternate.clip.id;
			if (damage === 'missing-kind-wrong-source') picture.sourceId = speech.id;
			if (damage.startsWith('missing-kind-no-sequence') || damage === 'mixed-missing-both') delete picture.sequenceId;
			if (damage === 'competing-sequence') raw.sequences[0]!.trackIds.push(alternate.track.id);
			if (damage === 'damaged-clock' || damage === 'missing-ownership-with-damaged-clock') raw.sequences[1]!.rate = { num: 4, den: 0 };
			if (damage.endsWith('invalid-picture-extent') || damage === 'missing-picture-title-invalid-extent') {
				picture.sourceInFrame = alternate.timing.reference.frameCount;
			}
			if (damage === 'bad-original-digest' || damage === 'missing-picture-title-bad-digest') raw.sources[1]!.contentSha256 = 'f'.repeat(64);
		});
		let archive = edited;
		if (mixed) {
			const asset = exported.manifest.assets.find(candidate => candidate.sourceId === guide.id);
			assert.ok(asset && 'entry' in asset && typeof asset.entry === 'string');
			const entries = unzipSync(new Uint8Array(await edited.arrayBuffer()));
			const body = entries[asset.entry];
			assert.ok(body && body.byteLength > 4);
			body[4] = body[4]! ^ 0xff;
			archive = new Blob([Uint8Array.from(zipSync(entries, { level: 0 }))], { type: edited.type });
		}
		let resolutions = 0;
		let guideOwnershipEntries = 0;
		const set = Map.prototype.set;
		const measure = scaled ? context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
			if (typeof key === 'string' && key.startsWith('guide-') && new Error().stack?.includes('at repairSoundscaperRecoveryVideoClipOwnership')) {
				guideOwnershipEntries += 1;
			}
			return set.call(this, key, value);
		}) : null;
		const open = controllerFixture ? controllerFixture.controller.actions.project.openScapeFile(
			new File([archive], 'Two Sequences.sscape'), ({ kind }) => {
				assert.equal(kind, 'recovery');
				return 'copy';
			}, { recoverOnly: true }) : runtime.importScapeProject(archive, recipient, { recover: true,
			resolveExternalMedia: () => {
				assert.ok(external);
				resolutions += 1;
				return Promise.resolve(new Blob([alternate.bytes], { type: alternate.source.mimeType }));
			},
		});
		const recovered = await open.finally(() => { measure?.mock.restore(); });
		assert.ok(recovered && 'project' in recovered);
		assert.equal(resolutions, external ? 1 : 0);
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const retainsPicture = damage === 'unrelated-metadata' || damage === 'missing-sequence' || damage === 'missing-kind'
			|| damage === 'mixed-missing-sequence' || damage === 'mixed-missing-kind' || damage === 'missing-kind-no-sequence'
			|| damage === 'mixed-missing-both' || damage === 'missing-ownership-and-metadata' || damage === 'missing-picture-title' || scaled;
		assert.deepEqual(reopened.clips.find(({ id }) => id === primary.clip.id), primary.clip);
		assertPcmChannelsEqual(await readCustodyPcm(recipient, speech), [PCM], 'reopened synchronized dialogue');
		const visuals = createProjectVisualService({ getProject: () => reopened, captureProject: () => reopened,
			assertProject: value => assert.equal(value, reopened), missingSourceIds: new Set(),
			sourceBuffers: new Map(), sourcePeaks: new Map(), waveformPcmWindows: new Map(), store: recipient,
			projectDurationFrames: () => SAMPLE_RATE, url: URL,
		});
		context.after(async () => { await visuals.dispose(); });
		for (const picture of retainsPicture ? pictures : [primary]) {
			const preview = await visuals.activateVideoSource(picture.source);
			assert.ok(preview?.mediaUrl);
			assert.deepEqual(new Uint8Array(await (await fetch(preview.mediaUrl)).arrayBuffer()), picture.bytes);
			const timing = canonicalMediaContentBlob(await recipient.loadMediaAsset(picture.timing.reference.storageKey));
			assert.deepEqual(new Uint8Array(await timing.arrayBuffer()), picture.timing.bytes);
			assert.ok(visuals.getClipVisualData(picture.clip.id)?.available);
		}
		const inputs: ReadonlyArray<{ kind: string; sourceId: string | null }> = createVideoExportPlan(reopened, { format: 'webm' }).inputs;
		assert.deepEqual(inputs.filter(({ kind }) => kind === 'video-source').map(({ sourceId }) => sourceId),
			(retainsPicture ? pictures : [primary]).map(({ source }) => source.id));
		const picturePath = `clips[${String(guides.length + 1)}]`;
		const changes = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		if (independentRepair) {
			assert.ok(changes.some(({ path, reasonCode }) => path === 'clips[0].kind' && reasonCode === 'data-reset'));
			assert.equal(reopened.clips.find(({ id }) => id === alternate.clip.id), undefined);
		}
		assert.equal(reopened.metadata.artist, project.metadata.artist);
		if (damage === 'missing-ownership-and-metadata') {
			assert.deepEqual(readSessionSnapshots(reopened), readSessionSnapshots(project).map(snapshot => ({ ...snapshot, sourceBindings: {} })));
			assert.ok(changes.some(({ path, reasonCode }) => path === 'metadata.year' && reasonCode === 'data-reset'));
		}
		const reports = changes.filter(({ path }) => path === `${picturePath}.sequenceId` || path === `${picturePath}.kind` || path === `${picturePath}.title`);
		const repairedFields = damage === 'missing-kind-no-sequence' || damage === 'mixed-missing-both'
			|| damage === 'missing-ownership-and-metadata' ? ['kind', 'sequenceId']
			: damage === 'missing-picture-title' ? ['title'] : damage === 'missing-sequence' || damage === 'mixed-missing-sequence' ? ['sequenceId']
				: damage === 'missing-kind' || damage === 'mixed-missing-kind' || scaled ? ['kind'] : [];
		assert.deepEqual(reports.map(({ path, reasonCode }) => [path, reasonCode]),
			repairedFields.map(field => [`${picturePath}.${field}`, 'data-reset']));
		if (mixed) {
			assert.equal(reopened.sources.some(({ id }) => id === guide.id), false);
			assert.ok(changes.some(({ path, reasonCode }) => path === 'sources[0]' && reasonCode === 'media-unavailable'));
			assert.ok(changes.some(({ path, reasonCode }) => path === 'clips[0]' && reasonCode === 'clip-media-unavailable'));
		}
		if (retainsPicture) {
			assert.deepEqual(reopened.clips, project.clips.filter(({ id }) => !mixed || id !== guides[0]!.clip.id));
			assert.deepEqual(reopened.tracks, project.tracks.map(track => mixed && track.id === guides[0]!.track.id ? { ...track, clipIds: [] } : track));
			assert.deepEqual(reopened.sequences, project.sequences);
			assert.deepEqual(reopened.clips.filter(clip => clip.avLinkId === 'alternate-sync').map(clip => {
				const { timelineStartFrame, timelineEndFrame } = resolveRuntimeClipProjection(reopened, clip);
				return [timelineStartFrame, timelineEndFrame];
			}), [[12_000, 24_000], [12_000, 24_000]]);
		} else {
			assert.equal(reopened.clips.some(({ id }) => id === alternate.clip.id), false);
			assert.equal(reopened.clips.find(({ id }) => id === dialogue.id)?.avLinkId, null);
		}
		if (scaled) {
			assertPcmChannelsEqual(await readCustodyPcm(recipient, guide), [guidePcm], 'independent guide PCM');
			assert.equal(guideOwnershipEntries, 0, 'only candidate picture ownership needs to be indexed');
		}
	});
}
