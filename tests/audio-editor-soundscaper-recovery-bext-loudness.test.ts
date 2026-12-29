/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBextPayload, type BextLoudnessField } from '../src/common/editor/broadcast-wave.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { readRiffChunks } from './helpers/read-riff-chunks.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

const invalidLoudness = {
	'true-peak': { maxTruePeakLevel: -120 },
	'loudness-range': { loudnessRange: -1 },
	'missing-measurement': { maxShortTermLoudness: undefined },
	'multiple-loudness': { loudnessValue: 'invalid', maxMomentaryLoudness: -15.125, maxShortTermLoudness: 100 },
} as const;
const loudnessOffsets: Readonly<Record<BextLoudnessField, number>> = {
	loudnessValue: 412, loudnessRange: 414, maxTruePeakLevel: 416, maxMomentaryLoudness: 418, maxShortTermLoudness: 420,
};

for (const damage of ['unrelated-metadata', 'true-peak', 'loudness-range', 'missing-measurement', 'multiple-loudness',
	'invalid-time-reference', 'unknown-field', 'unsupported-version'] as const) {
	void test(`Archive Recover Copy preserves the broadcast destination clock after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const pcm = createFixtureSamples(192, (index) => ((index * 17) % 97 - 48) / 64);
		const source = createAudioSource({ id: 'dialogue', frameCount: pcm.length, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'dialogue-clip', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'dialogue-track', clipIds: [clip.id] });
		const project = createSoundscaperProject({ id: 'archive-broadcast-recovery', sampleRate: 48_000, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track], selection: { startFrame: 32, endFrame: 96, trackIds: [track.id] },
			metadata: { title: 'Edited scene', album: 'Production cues', artist: 'Foley edit', bext: {
				description: 'Scene 52 production edit', originator: 'On-set recorder', originatorReference: 'SC52-A04',
				originationDate: '2026-03-05', originationTime: '12:34:56', timeReference: '4800000',
				loudnessValue: -19, loudnessRange: 7, maxTruePeakLevel: -2.25, maxMomentaryLoudness: -15,
				maxShortTermLoudness: -16, umid: '019a'.repeat(16), codingHistory: 'A=PCM,F=48000,W=24,M=mono,T=On-set recorder\n',
			} },
		});
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const changedLoudness = damage in invalidLoudness ? invalidLoudness[damage as keyof typeof invalidLoudness] : null;
		const fields = Object.keys(changedLoudness ?? {}) as BextLoudnessField[];
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: { year: unknown; bext: Record<string, unknown> } };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else if (changedLoudness) Object.assign(raw.metadata.bext, changedLoudness);
			else {
				raw.metadata.bext.maxTruePeakLevel = -120;
				if (damage === 'invalid-time-reference') raw.metadata.bext.timeReference = 'unknown';
				if (damage === 'unknown-field') raw.metadata.bext.unexpected = 'already incompatible';
				if (damage === 'unsupported-version') raw.metadata.bext.version = 1;
			}
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.selection, project.selection);
		assert.equal(reopened.metadata.album, project.metadata.album);
		const repair = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path.startsWith('metadata.bext.')) ?? [];
		const renderDelivery = async (value: SoundscaperProject, store: typeof recipient) => {
			const input = value.sources[0];
			assert.ok(input?.kind === 'audio');
			const stored: number[] = [];
			for await (const chunk of store.readSourceChunks(input.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcm]);
			const buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate: 48_000 });
			buffer.copyToChannel(Float32Array.from(stored), 0);
			engine.loadProject(projectForRuntimeConsumers(value), new Map([[input.id, buffer]]));
			const plan = createExportPlan(value, { format: 'bwf', range: 'selection', productName: 'Soundscaper',
				bitDepth: 24, channelCount: 1, sampleRate: 48_000 });
			assert.deepEqual([plan.range.startFrame, plan.range.endFrame, plan.outputFrames], [32, 96, 64]);
			const audio = await engine.renderMix({ startFrame: plan.range.startFrame, endFrame: plan.range.endFrame, includeTail: false });
			const bytes = Uint8Array.from(encodeWav(audioBufferChannels(audio), { sampleRate: 48_000, bitDepth: 24, dither: false, bext: plan.bext }));
			const chunks = readRiffChunks(bytes);
			const bext = chunks.get('bext');
			assert.ok(bext);
			const metadata = parseBextPayload(bext).metadata;
			assert.ok(metadata);
			return { bytes, metadata, bext, data: chunks.get('data') };
		};
		const original = await renderDelivery(project, sender);
		assert.equal(original.metadata.timeReference, '4800032');
		assert.ok(original.data?.some(byte => byte !== 0));
		const delivered = await renderDelivery(reopened, recipient);
		assert.deepEqual(delivered.data, original.data);
		if (damage === 'invalid-time-reference' || damage === 'unknown-field' || damage === 'unsupported-version') {
			assert.equal(reopened.metadata.bext, null);
			assert.equal(delivered.metadata.timeReference, '32');
			assert.deepEqual(repair, []);
			return;
		}
		assert.equal(delivered.metadata.timeReference, '4800032');
		const cleared = Object.fromEntries(fields.map(field => [field, null]));
		assert.deepEqual(delivered.metadata, { ...original.metadata, ...cleared });
		assert.deepEqual(reopened.metadata.bext, { ...project.metadata.bext, ...cleared });
		const expected = new Uint8Array(original.bytes);
		const riff = new DataView(expected.buffer);
		for (const field of fields) riff.setUint16(original.bext.byteOffset - original.bytes.byteOffset + loudnessOffsets[field], 0x7fff, true);
		assert.deepEqual(delivered.bytes, expected);
		assert.deepEqual(repair.map(({ path, reasonCode }) => [path, reasonCode]), fields.map(field => [`metadata.bext.${field}`, 'data-reset']));
	});
}
