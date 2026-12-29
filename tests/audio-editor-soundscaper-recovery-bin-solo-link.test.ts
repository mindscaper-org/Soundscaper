/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAudioClip, createAudioSource, createVideoClip, createVideoSource } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { controllerSession } from './helpers/soundscaper-controller-session.ts';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['omitted', 'invalid-link', 'invalid-extent', 'competing-item', 'unverified-picture', 'unavailable-pair'] as const) {
	void test(`A real Recover Copy only restores an intact standalone Project Bin picture after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const sampleRate = 48_000;
		const videoBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const video = createVideoSource({ id: 'camera', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: digestBytes(videoBytes), sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: { num: 4, den: 1 }, videoCodec: 'vp9' });
		await sender.writeMediaAsset(video.storageKey, new Blob([videoBytes], { type: 'video/webm' }));
		const sequence = { id: 'main', rate: { num: 4, den: 1 }, trackIds: [] };
		const picture = createVideoClip({ id: 'prepared-picture', title: 'Prepared wide shot', sourceId: video.id,
			sequenceId: sequence.id, sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 1, sourceFrameCount: 1, binItemId: 'wide-shot',
		}, { source: video, sequence, projectSampleRate: sampleRate });
		const audio = await Promise.all(['guide', 'dialogue'].map(async (id, index) => {
			const pcm = createFixtureSamples(12_000, (frame) => frame === 0 ? -0 : ((frame * (index + 3)) % 97 - 48) / 64);
			const source = createAudioSource({ id, sampleRate, channelCount: 1, frameCount: pcm.length });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			const clip = createAudioClip({ id: `bin-${id}`, sourceId: source.id, durationFrames: pcm.length,
				binItemId: index === 1 ? picture.binItemId : 'guide-item' });
			return { source, pcm, clip };
		}));
		const [guide, dialogue] = audio;
		assert.ok(guide && dialogue);
		const paired = damage === 'unavailable-pair';
		const project = createSoundscaperProject({ id: 'recover-standalone-bin', primarySequenceId: sequence.id, sequences: [sequence],
			sources: [video, guide.source, ...(paired ? [dialogue.source] : [])],
			projectBin: { clips: [picture, guide.clip, ...(paired ? [dialogue.clip] : [])] } });
		const runtime = createSoundscaperScapeNativeRuntime();
		const saved = await runtime.exportScapeProject(project, sender);
		assert.ok(saved.blob);
		const competing = { ...picture, id: 'rival-picture', sourceInFrame: 2 };
		const archive = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
			const { projectBin, sources } = document as { projectBin: { clips: Record<string, unknown>[] }; sources: Record<string, unknown>[] };
			const candidate = projectBin.clips[0]!;
			if (damage === 'invalid-link') candidate.avLinkId = 'previously-linked';
			else delete candidate.avLinkId;
			if (damage === 'invalid-extent') candidate.sourceInFrame = 4;
			if (damage === 'competing-item') projectBin.clips.push(competing);
			if (damage === 'unverified-picture') sources[0]!.contentSha256 = 'f'.repeat(64);
			if (paired) sources[2]!.contentSha256 = 'f'.repeat(64);
		});
		const { controller, store } = await controllerSession(context, { scapeProjectRuntime: runtime });
		const result: unknown = await controller.actions.project.openScapeFile(new File([archive], 'Reusable shot.sscape'), ({ kind }) => {
			assert.equal(kind, 'recovery');
			return 'copy';
		});
		assert.ok(result && typeof result === 'object' && 'recoveryChanges' in result);
		const changes = result.recoveryChanges;
		assert.ok(Array.isArray(changes));
		const active: unknown = controller.project;
		assert.ok(validateSoundscaperProject(active));
		const reopened: unknown = await store.loadProject(active.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const expected = damage === 'omitted' ? project.projectBin.clips : damage === 'competing-item' ? [guide.clip, competing] : [guide.clip];
		assert.deepEqual(reopened.projectBin.clips, expected);
		assert.deepEqual(await readCustodyPcm(store, guide.source), [guide.pcm]);
		assert.deepEqual((changes as readonly ProjectRecoveryChange[]).filter(({ path }) => path.endsWith('.avLinkId'))
			.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'omitted' ? [['projectBin.clips[0].avLinkId', 'data-reset']] : []);
		if (damage !== 'omitted') return;
		const preview = controller.actions.projectBin.getVisualData(picture.id);
		assert.equal(preview?.videoClip?.id, picture.id);
		assert.ok(preview?.mediaUrl);
		assert.deepEqual(new Uint8Array(await (await fetch(preview.mediaUrl)).arrayBuffer()), videoBytes);
		await controller.actions.projectBin.place(picture.id, { timelineStartFrame: 12_000 });
		const placed: unknown = controller.project;
		assert.ok(validateSoundscaperProject(placed));
		assert.equal(placed.clips.length, 1);
		const [clip] = placed.clips;
		assert.ok(clip?.kind === 'video');
		const projection = resolveRuntimeClipProjection(placed, clip);
		assert.deepEqual([projection.timelineStartFrame, projection.timelineEndFrame, clip.sourceInFrame, clip.avLinkId], [12_000, 24_000, 1, null]);
	});
}
