/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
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

for (const damage of ['unrelated-metadata', 'absent-audio-type', 'explicit-invalid-type', 'contradictory-audio-fields',
	'conflicting-clip-owner', 'unverified-pcm', 'empty-audio-type', 'empty-competing-label-shape',
	'absent-audio-type-with-metadata', 'absent-audio-type-with-unverified-sibling', 'absent-audio-type-and-clip-kind',
	'absent-audio-type-and-clip-kind-with-metadata', 'absent-audio-type-and-clip-kind-with-unverified-pcm'] as const) {
	void test(`A real recovered archive renders exact tracks after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const lostSibling = damage === 'absent-audio-type-with-unverified-sibling';
		const unverifiedPcm = damage.endsWith('unverified-pcm');
		const missingClipKind = damage.includes('and-clip-kind');
		const entries = await Promise.all(['dialogue', 'music'].map(async (id, index) => {
			const pcm = new Float32Array(96).fill(index === 0 ? 0.5 : -0.25);
			const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
			packet.setUint32(0, pcm.length, true);
			for (const [frame, sample] of pcm.entries()) packet.setFloat32(4 + frame * 4, sample, true);
			const source = createAudioSource({ id: `${id}-source`, sampleRate, channelCount: 1, frameCount: pcm.length,
				contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: pcm.length,
				timelineStartFrame: 128 * index });
			const track = createAudioTrack({ id, name: id, gain: index === 0 ? 0.625 : 1, clipIds: [clip.id], locked: index === 0 });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { pcm, source, clip, track };
		}));
		const emptyCase = damage === 'empty-audio-type' || damage === 'empty-competing-label-shape';
		const empty = createAudioTrack({ id: 'next-take', name: 'Next take', gain: 0.625, clipIds: [],
			effects: [createEffect('highpass', { id: 'narration-filter', params: { frequency: 120, q: 1 } })] });
		const project = createSoundscaperProject({ id: 'recover-missing-audio-type', sampleRate, masterChannels: 1,
			sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip),
			tracks: [...entries.map(({ track }) => track), ...(emptyCase ? [empty] : [])],
			automationLanes: emptyCase ? [{ id: 'planned-take-gain', timebase: 'absolute-samples',
				address: { kind: 'strip', strip: { kind: 'track', id: empty.id }, parameterId: 'gain' },
				points: [{ id: 'recording-level', position: 0, value: 0.625 }], segments: [],
			}] : [],
			selection: { startFrame: 16, endFrame: 64, trackIds: emptyCase ? ['dialogue', empty.id] : ['dialogue'], clipIds: ['dialogue-clip'] },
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
		assert.equal(expected[30], 0.15625);
		assert.ok(expected[150]! < -0.1);
		const runtime = createSoundscaperScapeNativeRuntime();
		const archive = await runtime.exportScapeProject(project, sender);
		assert.ok(archive.blob);
		const damagedDocument = await rewriteScapeProjectDocument(archive.blob, (document: unknown) => {
			const raw = document as { tracks: Record<string, unknown>[]; clips: Record<string, unknown>[]; metadata: Record<string, unknown> };
			if (emptyCase) {
				delete raw.tracks[2]!.type;
				if (damage === 'empty-competing-label-shape') raw.tracks[2]!.labels = [];
			} else if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'explicit-invalid-type') raw.tracks[0]!.type = 'opaque-future';
			else {
				delete raw.tracks[0]!.type;
				if (damage.endsWith('with-metadata')) raw.metadata.year = 2026;
				if (missingClipKind) delete raw.clips[0]!.kind;
				if (damage === 'contradictory-audio-fields') raw.tracks[0]!.labels = [];
				if (damage === 'conflicting-clip-owner') raw.tracks[1]!.clipIds = ['music-clip', 'dialogue-clip'];
			}
		});
		const damaged = unverifiedPcm || lostSibling ? await rewriteScapeManifest(damagedDocument, (manifest: unknown) => {
			const { assets } = manifest as { assets: { sourceId: string; sha256: string }[] };
			const target = assets.find(({ sourceId }) => sourceId === (lostSibling ? 'music-source' : 'dialogue-source'));
			assert.ok(target);
			target.sha256 = 'f'.repeat(64);
		}) : damagedDocument;
		const result = await runtime.importScapeProject(damaged, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		const actual = await render(reopened, recipient);
		assert.deepEqual(actual.slice(128, 224), lostSibling ? new Float32Array(96) : expected.slice(128, 224));
		const changes = (result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined) ?? [];
		const typeRepairs = changes.filter(({ path }) => path.endsWith('.type'));
		assert.deepEqual(changes.filter(({ path }) => path === 'clips[0].kind').map(({ reasonCode }) => reasonCode),
			missingClipKind && !unverifiedPcm ? ['data-reset'] : []);
		if (damage === 'conflicting-clip-owner') {
			assert.deepEqual(reopened.tracks.map(({ id }) => id), ['music']);
			assert.deepEqual(typeRepairs, []);
			return;
		}
		if (damage === 'explicit-invalid-type' || damage === 'contradictory-audio-fields' || unverifiedPcm) {
			assert.deepEqual(reopened.sources, project.sources.slice(1));
			assert.deepEqual(reopened.tracks, project.tracks.slice(1));
			assert.deepEqual(reopened.clips, project.clips.slice(1));
			assert.equal(actual[30], 0);
			assert.deepEqual(typeRepairs, []);
			return;
		}
		assert.equal(actual[30], expected[30], `dialogue after ${damage}`);
		if (lostSibling) {
			assert.deepEqual(actual.slice(0, 128), expected.slice(0, 128));
			assert.deepEqual(reopened.sources, project.sources.slice(0, 1));
			assert.deepEqual(reopened.clips, project.clips.slice(0, 1));
			assert.deepEqual(reopened.tracks, [project.tracks[0], { ...project.tracks[1], clipIds: [] }]);
			assert.deepEqual(typeRepairs.map(({ path, reasonCode }) => [path, reasonCode]), [['tracks[0].type', 'data-reset']]);
			return;
		}
		assert.deepEqual(actual, expected);
		if (damage === 'empty-competing-label-shape') {
			assert.deepEqual(reopened.tracks, project.tracks.slice(0, 2));
			assert.deepEqual(reopened.automationLanes, []);
			assert.deepEqual(typeRepairs, []);
			return;
		}
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.sequences, project.sequences);
		assert.deepEqual(reopened.selection, project.selection);
		assert.deepEqual(reopened.mixer, project.mixer);
		assert.deepEqual(reopened.automationLanes, project.automationLanes);
		const repairedType = damage.startsWith('absent-audio-type') ? 'tracks[0].type' : damage === 'empty-audio-type' ? 'tracks[2].type' : null;
		assert.deepEqual(typeRepairs.map(({ path, reasonCode }) => [path, reasonCode]), repairedType ? [[repairedType, 'data-reset']] : []);
		if (emptyCase) assert.match(typeRepairs[0]!.reason, /saved insert rack and controls/u);
	});
}
