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
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'outside-envelope-point', 'multiple-outside-points', 'musical-fixed-extent', 'bad-source-range',
	'duplicate-clip-id', 'duplicate-frame', 'malformed-envelope', 'all-points-outside', 'no-endpoint', 'competing-owner'] as const) {
	void test(`A reopened Recover Copy keeps the authored dialogue envelope after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const voiceSource = createAudioSource({ id: 'dialogue-source', frameCount: 128, sampleRate: 48_000, channelCount: 1 });
		const toneSource = createAudioSource({ id: 'tone-source', frameCount: 64, sampleRate: 48_000, channelCount: 1 });
		const voicePcm = createFixtureSamples(128, (frame) => 0.375 + (frame % 8) / 32);
		const tonePcm = new Float32Array(64).fill(-0.25);
		for (const [source, pcm] of [[voiceSource, voicePcm], [toneSource, tonePcm]] as const) {
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
		}
		const start = 16;
		const envelope = [{ frame: 0, value: 0.875 }, { frame: 24, value: 0.25 },
			...(damage === 'no-endpoint' ? [] : [{ frame: 64, value: 0.75 }])];
		const dialogue = createAudioClip({ id: 'speech', sourceId: voiceSource.id, durationFrames: 64, timelineStartFrame: start,
			sourceStartFrame: 8, fadeInFrames: 4, fadeOutFrames: 6, fadeOutShape: 3, envelope,
			...(damage === 'musical-fixed-extent' ? { anchor: 'musical', musicalExtent: 'fixedSamples', musicalStartBeat: { num: 1, den: 1_500 } } : {}),
		});
		const tone = createAudioClip({ id: 'tone', sourceId: toneSource.id, durationFrames: 64, timelineStartFrame: 128, fadeOutFrames: 8 });
		const tracks = [createAudioTrack({ id: 'voice', clipIds: [dialogue.id] }), createAudioTrack({ id: 'tone-track', clipIds: [tone.id] })];
		const project = createSoundscaperProject({ id: 'recover-clip-envelope-extent', sampleRate: 48_000, masterChannels: 1,
			sources: [voiceSource, toneSource], tracks, clips: [dialogue, tone], selection: { startFrame: 24, endFrame: 60, trackIds: ['voice'], clipIds: [dialogue.id] } });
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
		const originalRender = await render(project);
		assert.ok(originalRender[start + 32]! > 0);
		assert.ok(originalRender[140]! < 0);
		const tail = { frame: 65, value: damage === 'malformed-envelope' ? 'unknown' : 0.5 };
		const broken = { ...dialogue, envelope: [...(damage === 'all-points-outside' ? [] : dialogue.envelope), tail,
			...(damage === 'duplicate-frame' ? [{ frame: 65, value: 0.25 }] : []),
			...(damage === 'multiple-outside-points' ? [{ frame: 80, value: 0.25 }, { frame: 100, value: 0.625 }] : [])],
			...(damage === 'bad-source-range' ? { sourceStartFrame: 128 } : {}) };
		const duplicate = { ...dialogue, sourceStartFrame: 11 };
		const competitor = createAudioTrack({ id: 'competing-owner', clipIds: [dialogue.id] });
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } }
			: { ...project, clips: [broken, ...(damage === 'duplicate-clip-id' ? [duplicate] : []), tone],
				...(damage === 'competing-owner' ? { tracks: [...project.tracks, competitor] } : {}) };
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const review = await recovery.inspect(project.id);
		assert.equal(review.candidates[0]?.status, 'repairable');
		const copy = await recovery.recover(review, 0);
		const reopened: unknown = await store.loadProject(copy.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		const rendered = await render(reopened);
		assert.deepEqual(rendered.slice(128, 192), originalRender.slice(128, 192));
		const envelopeReports = copy.changes.filter(({ path }) => path.startsWith('clips[0].envelope'));
		if (damage === 'duplicate-clip-id') {
			assert.deepEqual(reopened.clips, [duplicate, tone]);
			assert.notDeepEqual(rendered.slice(start, start + 64), originalRender.slice(start, start + 64));
			assert.deepEqual(envelopeReports, []);
			return;
		}
		if (damage === 'bad-source-range' || damage === 'duplicate-frame' || damage === 'malformed-envelope'
			|| damage === 'all-points-outside' || damage === 'no-endpoint' || damage === 'competing-owner') {
			assert.deepEqual(reopened.clips, [tone]);
			assert.ok(rendered.slice(start, start + 64).every(sample => sample === 0));
			assert.deepEqual(envelopeReports, []);
			return;
		}
		assert.equal(rendered[start + 32], originalRender[start + 32], `Dialogue after reopen is ${String(rendered[start + 32])}, expected ${String(originalRender[start + 32])}`);
		assert.deepEqual(rendered, originalRender);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(reopened.selection, project.selection);
		const omittedSlots = damage === 'multiple-outside-points' ? '3..5' : '3';
		assert.deepEqual(envelopeReports.map(({ path, reasonCode }) => [path, reasonCode]), damage === 'unrelated-metadata'
			? [] : [[`clips[0].envelope[${omittedSlots}]`, 'data-reset']]);
	});
}
