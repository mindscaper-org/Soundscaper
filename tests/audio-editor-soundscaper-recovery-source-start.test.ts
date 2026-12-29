/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'missing-proven-source-start', 'earlier-omitted-clip', 'spare-frame-slack', 'explicit-invalid-source-start',
	'impossible-trim-bounds', 'unverified-source', 'competing-owner', 'unadmitted-owner', 'filtered-duplicate'] as const) {
	void test(`A real recovered archive renders exact source samples after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const entries = await Promise.all(['dialogue', 'music'].map(async (id, index) => {
			const pcm = createFixtureSamples(96, (frame) => index === 0 ? (frame + 1) / 128 : -0.25);
			const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
			packet.setUint32(0, pcm.length, true);
			for (const [frame, sample] of pcm.entries()) packet.setFloat32(4 + frame * 4, sample, true);
			const source = createAudioSource({ id: `${id}-source`, sampleRate, channelCount: 1, frameCount: pcm.length,
				contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: index === 0 ? 64 : pcm.length,
				timelineStartFrame: 128 * index,
				...(index === 0 ? { sourceStartFrame: 12, sourceDurationFrames: 64, trimStartFrames: 12, trimEndFrames: 20 } : {}),
			});
			const track = createAudioTrack({ id, name: id, clipIds: [clip.id] });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { pcm, source, clip, track };
		}));
		const project = createSoundscaperProject({ id: 'recover-unique-source-start', sampleRate, masterChannels: 1,
			sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip), tracks: entries.map(({ track }) => track),
			selection: { startFrame: 16, endFrame: 48, trackIds: ['dialogue'], clipIds: ['dialogue-clip'] },
		});
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const render = async (value: SoundscaperProject, store: typeof sender) => {
			const buffers = new Map<string, AudioBuffer>();
			for (const source of value.sources) {
				assert.equal(source.kind, 'audio');
				const pcm: number[] = [];
				for await (const chunk of store.readSourceChunks(source.storageKey)) pcm.push(...chunk.channels[0]!);
				assert.deepEqual(pcm, [...entries.find(entry => entry.source.id === source.id)!.pcm]);
				const buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate: source.sampleRate });
				buffer.copyToChannel(Float32Array.from(pcm), 0);
				buffers.set(source.id, buffer);
			}
			engine.loadProject(projectForRuntimeConsumers(value), buffers);
			return audioBufferChannels(await engine.renderMix({ startFrame: 0, endFrame: 224, includeTail: false }))[0]!.slice();
		};
		const expected = await render(project, sender);
		assert.equal(expected[30], 0.16796875);
		assert.ok(expected[150]! < -0.1);
		const runtime = createSoundscaperScapeNativeRuntime();
		const archive = await runtime.exportScapeProject(project, sender);
		assert.ok(archive.blob);
		const damagedDocument = await rewriteScapeProjectDocument(archive.blob, (document: unknown) => {
			const raw = document as { clips: Record<string, unknown>[]; tracks: Record<string, unknown>[]; metadata: Record<string, unknown> };
			const clip = raw.clips[0]!;
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-invalid-source-start') clip.sourceStartFrame = -1;
			else {
				delete clip.sourceStartFrame;
				if (damage === 'spare-frame-slack') {
					clip.trimEndFrames = 12;
					for (const sourceStartFrame of [12, 20]) {
						assert.ok(validateSoundscaperProject({ ...raw, clips: [{ ...clip, sourceStartFrame }, ...raw.clips.slice(1)] }));
					}
				}
				if (damage === 'impossible-trim-bounds') clip.trimEndFrames = 24;
				if (damage === 'competing-owner') raw.tracks[1]!.clipIds = ['music-clip', 'dialogue-clip'];
				if (damage === 'unadmitted-owner') raw.tracks.push({ ...raw.tracks[1], id: 'unadmitted-owner', type: 'opaque-future', clipIds: ['dialogue-clip'] });
				if (damage === 'filtered-duplicate') raw.clips.push({ ...clip, sourceId: 'unavailable-duplicate-source' });
				if (damage === 'earlier-omitted-clip') raw.clips.unshift({ ...clip, id: 'unavailable-clip', sourceId: 'unavailable-source' });
			}
		});
		const damaged = damage === 'unverified-source' ? await rewriteScapeManifest(damagedDocument, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; sha256: string }[] };
			const target = assets.find(({ sourceId }) => sourceId === 'dialogue-source');
			assert.ok(target);
			target.sha256 = 'f'.repeat(64);
		}) : damagedDocument;
		const result = await runtime.importScapeProject(damaged, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const actual = await render(reopened, recipient);
		assert.deepEqual(actual.slice(128, 224), expected.slice(128, 224));
		const offsetRepairs = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.endsWith('.sourceStartFrame')) ?? [];
		const sourceSlot = damage === 'missing-proven-source-start' ? 0 : damage === 'earlier-omitted-clip' ? 1 : null;
		if (damage !== 'unrelated-metadata' && sourceSlot === null) {
			assert.deepEqual(reopened.clips, project.clips.slice(1));
			assert.equal(actual[30], 0);
			assert.deepEqual(offsetRepairs, []);
			return;
		}
		assert.equal(actual[30], expected[30], `dialogue after ${damage}`);
		assert.deepEqual(actual, expected);
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.selection, project.selection);
		assert.deepEqual(offsetRepairs.map(({ path, reasonCode }) => [path, reasonCode]), sourceSlot === null
			? [] : [[`clips[${String(sourceSlot)}].sourceStartFrame`, 'data-reset']]);
	});
}
