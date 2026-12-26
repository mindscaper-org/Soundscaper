/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';

for (const damage of ['unrelated-metadata', 'incoming-fade-shape', 'outgoing-fade-shape', 'both-fade-shapes',
	'missing-source', 'invalid-duration', 'duplicate-id'] as const) {
	void test(`A recovered clip renders its surviving fade after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const voiceSource = createAudioSource({ id: 'dialogue-source', frameCount: 96, sampleRate: 48_000, channelCount: 1 });
		const toneSource = createAudioSource({ id: 'tone-source', frameCount: 64, sampleRate: 48_000, channelCount: 1 });
		const voicePcm = new Float32Array(96).fill(0.5);
		const tonePcm = new Float32Array(64).fill(-0.25);
		for (const [source, pcm] of [[voiceSource, voicePcm], [toneSource, tonePcm]] as const) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const start = 16;
		const dialogue = createAudioClip({ id: 'speech', sourceId: voiceSource.id, durationFrames: 64, timelineStartFrame: start,
			sourceStartFrame: 8, fadeInFrames: 16, fadeOutFrames: 16, fadeInShape: 2, fadeOutShape: 3 });
		const tone = createAudioClip({ id: 'tone', sourceId: toneSource.id, durationFrames: 64, timelineStartFrame: 128, fadeOutFrames: 8 });
		const tracks = [createAudioTrack({ id: 'voice', clipIds: [dialogue.id] }), createAudioTrack({ id: 'tone-track', clipIds: [tone.id] })];
		const project = createSoundscaperProject({ id: 'recover-fade-shape', sampleRate: 48_000, masterChannels: 1,
			sources: [voiceSource, toneSource], tracks, clips: [dialogue, tone] });
		const render = async (value: SoundscaperProject) => {
			const buffers = new Map<string, AudioBuffer>();
			for (const source of value.sources) {
				assert.equal(source.kind, 'audio');
				const pcm: number[] = [];
				for await (const chunk of store.readSourceChunks(source.storageKey)) pcm.push(...chunk.channels[0]!);
				assert.deepEqual(pcm, source.id === voiceSource.id ? [...voicePcm] : [...tonePcm]);
				const buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate: source.sampleRate });
				buffer.copyToChannel(Float32Array.from(pcm), 0);
				buffers.set(source.id, buffer);
			}
			engine.loadProject(projectForRuntimeConsumers(value), buffers);
			const audio = await engine.renderMix({ startFrame: 0, endFrame: 192, includeTail: false });
			return audioBufferChannels(audio)[0]!.slice();
		};
		const resetIn = damage === 'incoming-fade-shape' || damage === 'both-fade-shapes';
		const resetOut = damage === 'outgoing-fade-shape' || damage === 'both-fade-shapes';
		const expectedDialogue = { ...dialogue };
		if (resetIn) Reflect.deleteProperty(expectedDialogue, 'fadeInShape');
		if (resetOut) Reflect.deleteProperty(expectedDialogue, 'fadeOutShape');
		const originalRender = await render(project);
		const expectedRender = await render(createSoundscaperProject({ ...project, clips: [expectedDialogue, tone] }));
		assert.ok(expectedRender.slice(start + 16, start + 48).some(sample => sample !== 0));
		assert.equal(expectedRender.slice(start + 1, start + 16).some((sample, index) => sample !== originalRender[start + 1 + index]), resetIn);
		assert.equal(expectedRender.slice(start + 48, start + 64).some((sample, index) => sample !== originalRender[start + 48 + index]), resetOut);
		const broken = { ...dialogue,
			...(damage === 'outgoing-fade-shape' ? {} : { fadeInShape: 0 }),
			...(resetOut ? { fadeOutShape: 'unknown-curve' } : {}),
			...(damage === 'missing-source' ? { sourceId: 'missing' } : {}),
			...(damage === 'invalid-duration' ? { durationFrames: -1 } : {}) };
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, clips: [broken, ...(damage === 'duplicate-id' ? [dialogue] : []), tone] };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recover = createSoundscaperProjectRecoveryActions(store);
		const inspection = await recover.inspect(project.id);
		assert.equal(inspection.candidates[0]?.status, 'repairable');
		const result = await recover.recover(inspection, 0);
		const reopened: unknown = await store.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		const rendered = await render(reopened);
		assert.deepEqual(rendered.slice(128, 192), originalRender.slice(128, 192));
		const fadeReports = result.changes.filter(({ path }) => /\.fade(?:In|Out)Shape$/u.test(path));
		if (damage === 'missing-source' || damage === 'invalid-duration') {
			assert.deepEqual(reopened.clips, [tone]);
			assert.deepEqual(reopened.sources, [toneSource]);
			assert.ok(rendered.slice(start, start + 64).every(sample => sample === 0));
			assert.deepEqual(fadeReports, []);
			return;
		}
		assert.deepEqual(rendered, expectedRender);
		assert.deepEqual(reopened.clips, [expectedDialogue, tone]);
		assert.deepEqual(reopened.sources, [voiceSource, toneSource]);
		assert.deepEqual(fadeReports.map(({ path, reasonCode }) => [path, reasonCode]), [
			...(resetIn ? [['clips[0].fadeInShape', 'data-reset']] : []),
			...(resetOut ? [['clips[0].fadeOutShape', 'data-reset']] : []),
		]);
	});
}
