/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { authoredAdmChannelCount, validateAdmAuthoredRouting, type RoutingProject } from '../src/common/editor/adm-project-metadata.ts';
import { createSpatialExportRenderProject } from '../src/common/editor/controller/export/internal/spatial-render-project.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { inspectWavBlobPcm } from '../src/common/editor/wav-import.js';
import { encodeWav } from '../src/common/editor/wav.js';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const speakers = ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'] as const;

for (const damage of ['unrelated-metadata', 'missing-master-width', 'contradictory-width', 'invalid-adm-layout',
	'contradictory-routing', 'missing-adm-authority'] as const) {
	void test(`Archive Recover Copy reopens an authored multichannel programme after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const audio = await Promise.all(['bed', 'narration'].map(async (id, index) => {
			const pcm = Array.from({ length: index ? 1 : speakers.length }, (_, channel) => createFixtureSamples(192, (frame) =>
				((frame * 17) % 97 - 48) / 512 + (index ? 16 : channel + 1) / 32));
			const source = createAudioSource({ id: `${id}-source`, sampleRate: 48_000, frameCount: pcm[0]!.length, channelCount: pcm.length });
			const clip = createAudioClip({ id: `${id}-clip`, sourceId: source.id, durationFrames: source.frameCount });
			const track = createAudioTrack({ id, clipIds: [clip.id] });
			const writer = await sender.beginSourceWrite(source.storageKey, source);
			await writer.write(pcm);
			await writer.commit();
			return { pcm, source, clip, track };
		}));
		const project = createSoundscaperProject({ id: 'authored-adm-recovery', sampleRate: 48_000,
			sources: audio.map(({ source }) => source), clips: audio.map(({ clip }) => clip), tracks: audio.map(({ track }) => track),
			metadata: { title: 'Scene 52', album: 'Production cues',
				bext: { description: 'Authored programme', originator: 'On-set recorder', originationDate: '2026-03-05', originationTime: '12:34:56' },
				adm: {
				mode: 'authored', programme: { name: 'Drama programme', language: 'eng' }, content: { name: 'International mix', language: 'eng' },
				bed: { name: 'Production bed', layout: '5.1', assignments: speakers.map((bedChannel, sourceChannel) => ({
					stripKind: 'track', stripId: 'bed', sourceChannel, bedChannel, gain: 1,
				})) },
				objects: [{ id: 'narration-object', name: 'Narration', stripKind: 'track', stripId: 'narration', sourceChannel: 0, gain: 1,
					position: { azimuth: 30, elevation: 10, distance: 0.8 } }],
			} },
		});
		assert.equal(project.masterChannels, 7);
		assert.equal(authoredAdmChannelCount(project.metadata.adm), 7);
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as Record<string, unknown> & {
				metadata: { year: unknown; adm: { bed: { layout: unknown }; objects: { sourceChannel: number }[] } | null };
			};
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (damage === 'contradictory-width') raw.masterChannels = 4;
			else {
				delete raw.masterChannels;
				if (damage === 'missing-adm-authority') raw.metadata.adm = null;
				if (damage === 'invalid-adm-layout') raw.metadata.adm!.bed.layout = 'unknown';
				if (damage === 'contradictory-routing') {
					raw.metadata.adm!.objects[0]!.sourceChannel = 1;
					const width = authoredAdmChannelCount(raw.metadata.adm);
					assert.equal(width, 7);
					const guessed = { ...raw, masterChannels: width };
					assert.ok(validateSoundscaperProject(guessed));
					assert.ok(validateAdmAuthoredRouting(guessed.metadata.adm, guessed as unknown as RoutingProject).some(issue =>
						issue.code === 'source-channel-out-of-range' && issue.stripId === 'narration' && issue.sourceChannel === 1));
					assert.throws(() => createExportPlan(guessed, { format: 'bw64' }), /ADM routing is incomplete/u);
				}
			}
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.tracks, project.tracks);
		assert.equal(reopened.metadata.album, project.metadata.album);
		const reports = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path, reasonCode }) => path === 'masterChannels' && reasonCode === 'data-reset') ?? [];
		const buffersFrom = async (value: SoundscaperProject, store: typeof recipient) => {
			const buffers = new Map<string, AudioBuffer>();
			for (const source of value.sources) {
				assert.ok(source.kind === 'audio');
				const stored = createFixtureArray(source.channelCount, () => [] as number[]);
				for await (const chunk of store.readSourceChunks(source.storageKey)) chunk.channels.forEach((plane, index) => stored[index]!.push(...plane));
				assert.deepEqual(stored, audio.find(entry => entry.source.id === source.id)?.pcm.map(plane => [...plane]));
				const buffer = new AudioBuffer({ numberOfChannels: stored.length, length: source.frameCount, sampleRate: source.sampleRate });
				stored.forEach((plane, index) => buffer.copyToChannel(Float32Array.from(plane), index));
				buffers.set(source.id, buffer);
			}
			return buffers;
		};
		const deliver = async (value: SoundscaperProject, buffers: ReadonlyMap<string, AudioBuffer>) => {
			const plan = createExportPlan(value, { format: 'bw64', bitDepth: 24, dither: 'none' });
			assert.ok(plan.adm && plan.preDataChunks && plan.trailingChunks);
			assert.equal(plan.channelCount, 7);
			engine.loadProject(projectForRuntimeConsumers(createSpatialExportRenderProject(value, plan)), buffers);
			const mixed = await engine.renderMix({ startFrame: 0, endFrame: 192, includeTail: false });
			const planes = audioBufferChannels(mixed);
			assert.equal(planes.length, 7);
			assert.ok(planes[5]![60]! > 0);
			assert.ok(planes[6]![60]! > planes[5]![60]!);
			const bytes = Uint8Array.from(encodeWav(planes, { container: 'bw64', sampleRate: plan.sampleRate, bitDepth: 24, dither: 'none',
				bext: plan.bext, preDataChunks: plan.preDataChunks, trailingChunks: plan.trailingChunks }));
			const layout = await inspectWavBlobPcm(new Blob([bytes], { type: 'audio/wav' }));
			assert.deepEqual([layout.channelCount, layout.frameCount, layout.adm?.valid], [7, 192, true]);
			return bytes;
		};
		const original = await deliver(project, await buffersFrom(project, sender));
		const buffers = await buffersFrom(reopened, recipient);
		if (damage === 'contradictory-width' || damage === 'invalid-adm-layout' || damage === 'contradictory-routing'
			|| damage === 'missing-adm-authority') {
			assert.equal(reopened.masterChannels, damage === 'contradictory-width' ? 4 : 2);
			assert.equal(reopened.metadata.adm, null);
			assert.throws(() => createExportPlan(reopened, { format: 'bw64' }), /requires ADM metadata/u);
			assert.deepEqual(reports, []);
			return;
		}
		assert.deepEqual(await deliver(reopened, buffers), original);
		assert.deepEqual(reopened.metadata.adm, project.metadata.adm);
		assert.deepEqual(reopened.mixer, project.mixer);
		assert.equal(reports.length, damage === 'missing-master-width' ? 1 : 0);
	});
}
