/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createAudioClip, createAudioSource, createVideoClip, createVideoSource } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { COPY, createAudioEditorController, createMemoryEngine } from './helpers/audio-editor-controller-harness.js';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

type ControllerOptions = NonNullable<Parameters<typeof createAudioEditorController>[1]>;

for (const damage of ['unrelated-metadata', 'missing-bin-link', 'missing-link-many-independent', 'unrelated-bin-damage', 'invalid-video-placement',
	'conflicting-item', 'duplicate-clip-id', 'incompatible-pair', 'bad-original'] as const) {
	void test(`Archive Recovery preserves synchronized Project Bin placement after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); });
		const videoBytes = Uint8Array.from(await readFile(new URL('./browser/fixtures/corridorkey/cfr-colors.webm', import.meta.url)));
		const video = createVideoSource({ id: 'camera', mimeType: 'video/webm', width: 1280, height: 720,
			contentSha256: digestBytes(videoBytes), sampleFrameCount: 48_000, sourceFrameCount: 4, frameRate: { num: 4, den: 1 }, videoCodec: 'vp9' });
		await sender.writeMediaAsset(video.storageKey, new Blob([videoBytes], { type: 'video/webm' }));
		const pcmFor = (index: number) => createFixtureSamples(12_000, (frame) =>
			frame === 0 ? -0 : ((frame * (index + 3)) % 97 - 48) / 64);
		const audio = await Promise.all(['dialogue', 'room-tone'].map(async (id, index) => {
			const pcm = pcmFor(index);
			const source = createAudioSource({ id, sampleRate: 48_000, channelCount: 1, frameCount: pcm.length });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return source;
		}));
		const sequence = { id: 'main', rate: { num: 4, den: 1 }, trackIds: [] };
		const visual = createVideoClip({ id: 'bin-video', title: 'Prepared camera cut', sourceId: video.id,
			sequenceId: sequence.id, sequenceStartFrame: 0, sequenceFrameCount: 1, sourceInFrame: 1, sourceFrameCount: 1, binItemId: 'synchronized-cut',
		}, { source: video, sequence, projectSampleRate: 48_000 });
		const binAudio = audio.map((source, index) => createAudioClip({ id: `bin-${source.id}`, sourceId: source.id,
			binItemId: index === 0 ? 'synchronized-cut' : 'ambient-bed', title: index === 0 ? 'Prepared camera cut' : 'Ambient bed',
			durationFrames: source.frameCount }));
		const guides = damage === 'missing-link-many-independent' ? createFixtureArray(64, (position) =>
			createAudioClip({ id: `guide-${String(position)}`, sourceId: audio[1]!.id, durationFrames: 128,
				sourceStartFrame: position * 128 })) : [];
		const project = createSoundscaperProject({ id: 'recover-bin-av-slot', primarySequenceId: sequence.id, sequences: [sequence],
			sources: [video, ...audio], projectBin: { clips: [visual, binAudio[1]!, binAudio[0]!, ...guides] } });
		assert.equal(project.projectBin.clips[0]?.avLinkId, null);
		const native = createSoundscaperScapeNativeRuntime();
		const exported = await native.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { projectBin: { clips: Record<string, unknown>[] }; metadata: Record<string, unknown>;
				sources: Record<string, unknown>[] };
			if (damage === 'unrelated-metadata') raw.metadata = { damaged: true };
			else {
				const [camera, tone, dialogue] = raw.projectBin.clips;
				assert.ok(camera && tone && dialogue);
				if (damage === 'duplicate-clip-id') raw.projectBin.clips.push({ ...camera, sourceInFrame: 2 });
				delete camera.avLinkId;
				if (damage === 'unrelated-bin-damage') raw.projectBin.clips.splice(1, 0, { ...tone, id: 'bad-clip', binItemId: 'damaged', durationFrames: -1 });
				if (damage === 'invalid-video-placement') camera.sourceInFrame = 5;
				if (damage === 'conflicting-item') raw.projectBin.clips.push({ ...dialogue, id: 'alternative-audio' });
				if (damage === 'incompatible-pair') { dialogue.durationFrames = 6_000; dialogue.sourceDurationFrames = 6_000; }
				if (damage === 'bad-original') raw.sources[0]!.contentSha256 = 'f'.repeat(64);
			}
		});
		const runtime = createSoundscaperProjectRuntimeSelection();
		const controller = createAudioEditorController(null, { headless: true, productId: 'soundscaper', locale: 'en', copy: COPY,
			store: recipient, projectRuntime: runtime, sessionController: runtime.createSessionController(), scapeProjectRuntime: native,
			engine: createMemoryEngine() as unknown as ControllerOptions['engine'],
		});
		context.after(async () => { await controller.dispose(); });
		await controller.ready;
		const clone = structuredClone;
		let binDrafts = 0;
		const probe = guides.length ? context.mock.method(globalThis, 'structuredClone', (value: unknown, options?: StructuredSerializeOptions) => {
			if (value && typeof value === 'object' && 'id' in value && value.id === project.id
				&& new Error().stack?.includes('at restoreSoundscaperRecoveryProjectBin')) binDrafts += 1;
			return clone(value, options);
		}) : undefined;
		const result = await controller.actions.project.openScapeFile(new File([archive], 'Reusable cut.sscape'), request => {
			assert.equal(request.kind, 'recovery');
			return 'copy';
		}).finally(() => { probe?.mock.restore(); });
		assert.ok(result && typeof result === 'object' && 'project' in result);
		const changes: unknown = Reflect.get(result, 'recoveryChanges');
		assert.ok(Array.isArray(changes));
		const linkReports = (changes as readonly ProjectRecoveryChange[]).filter(({ path }) => path.endsWith('.avLinkId'));
		const active = controller.project;
		assert.ok(validateSoundscaperProject(active));
		assert.notEqual(active.id, project.id);
		const reopened: unknown = await recipient.loadProject(active.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(active.projectBin, reopened.projectBin);
		for (const [index, original] of audio.entries()) {
			const media: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(source => source.id === original.id);
			assert.ok(media?.kind === 'audio');
			const stored: number[] = [];
			for await (const chunk of recipient.readSourceChunks(media.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcmFor(index)]);
		}
		const view = controller.actions.projectBin.getVisualData('bin-dialogue');
		await controller.actions.projectBin.place('bin-dialogue', { timelineStartFrame: 12_000 });
		await controller.actions.projectBin.place('bin-room-tone', { timelineStartFrame: 36_000 });
		const placed = controller.project;
		assert.ok(validateSoundscaperProject(placed));
		const placements = placed.clips.map(clip => ({ clip, position: resolveRuntimeClipProjection(placed, clip).timelineStartFrame }));
		const ambient = placements.find(({ clip }) => clip.sourceId === 'room-tone');
		assert.equal(ambient?.position, 36_000);
		assert.equal(ambient?.clip.avLinkId, null);
		assert.deepEqual(reopened.projectBin.clips.find(clip => clip.id === 'bin-room-tone'), project.projectBin.clips[1]);
		const linked = placements.filter(({ clip }) => clip.sourceId === 'camera' || clip.sourceId === 'dialogue');
		if (damage === 'invalid-video-placement' || damage === 'conflicting-item' || damage === 'incompatible-pair' || damage === 'bad-original') {
			assert.deepEqual(linked.map(({ clip }) => [clip.kind, clip.avLinkId]), [['audio', null]]);
			assert.deepEqual(linkReports, []);
			return;
		}
		assert.deepEqual(linked.map(({ clip }) => clip.kind).sort(), ['audio', 'video']);
		assert.ok(linked[0]?.clip.avLinkId);
		assert.equal(linked[0]?.clip.avLinkId, linked[1]?.clip.avLinkId);
		assert.deepEqual(linked.map(({ position }) => position), [12_000, 12_000]);
		if (damage === 'duplicate-clip-id') {
			assert.deepEqual(reopened.projectBin.clips, [project.projectBin.clips[1], project.projectBin.clips[2],
				{ ...project.projectBin.clips[0], sourceInFrame: 2 }]);
		} else {
			assert.deepEqual(reopened.projectBin, project.projectBin);
		}
		assert.deepEqual(linkReports.map(({ path, reasonCode }) => [path, reasonCode]),
			damage === 'missing-bin-link' || damage === 'unrelated-bin-damage' || damage === 'missing-link-many-independent'
			? [['projectBin.clips[0].avLinkId', 'data-reset']] : []);
		assert.equal(view?.videoClip?.id, 'bin-video');
		assert.ok(view?.mediaUrl);
		assert.deepEqual(new Uint8Array(await (await fetch(view.mediaUrl)).arrayBuffer()), videoBytes);
		const source = reopened.sources.find(entry => entry.id === video.id);
		assert.ok(source?.kind === 'video');
		assert.deepEqual(new Uint8Array(await canonicalMediaContentBlob(await recipient.loadMediaAsset(source.storageKey)).arrayBuffer()), videoBytes);
		if (guides.length) {
			context.diagnostic(`${String(binDrafts)} cloned Project Bin drafts while recovering one linked pair and 64 guides`);
			assert.ok(binDrafts <= 14, `cloned ${String(binDrafts)} Project Bin drafts`);
		}
	});
}
