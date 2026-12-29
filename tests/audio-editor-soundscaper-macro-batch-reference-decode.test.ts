/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMacroScriptHost } from '../src/common/editor/controller/effects/internal/macro/macro-script-host.ts';
import type { MacroAudioInput, MacroAudioInputResolver } from '../src/common/editor/macro-audio-input.ts';
import { createSampleRateConverter } from '../src/common/editor/sample-rate/converter.ts';
import { streamWavBlobPcm } from '../src/common/editor/wav-import.js';
import { encodeWav } from '../src/common/editor/wav.js';
import { createDesktopMacroFileBatchBinding } from '../src/soundscaper/desktop-macro-file-batch.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import type { createSoundscaperMacroFileSession } from '../src/soundscaper/macro-file-session.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

type BindingParent = Parameters<typeof createDesktopMacroFileBatchBinding>[0];
type SessionOptions = Parameters<typeof createSoundscaperMacroFileSession>[1];
type SessionController = ReturnType<NonNullable<SessionOptions['createController']>>;

void test('a desktop macro batch reuses alternating reference decodes and gives each script independent PCM', async () => {
	const rate = 48_000;
	const original = Float32Array.of(0.25, -0, -0.5, 0.125);
	const revised = Float32Array.of(-0.25, -0, 0.5, -0.125);
	const room = Float32Array.of(-0.5, 0.25, -0, 0.125);
	let reference = original;
	let picks = 0;
	const decodedRates: number[] = [];
	const observed: MacroAudioInput[] = [];
	const rates = [rate, rate, 96_000, 96_000, rate, rate, rate, rate];
	const makeAudioFile = (name: string, pcm: Float32Array) => new File([Uint8Array.from(encodeWav([pcm], {
		sampleRate: rate, float: true,
	}))], name, { type: 'audio/wav' });
	const fileService = {
		isDesktop: true,
		async chooseFiles() {
			const chooseRoom = picks % 2 === 1;
			picks += 1;
			return chooseRoom ? [{ id: 'room', name: 'Room.wav' }] : [{ id: 'lead', name: 'Lead.wav' }];
		},
		withReadDescriptors<Result>(descriptors: readonly { id: string; name: string }[], _options: unknown,
			consume: (files: readonly File[]) => Promise<Result>) {
			return consume(descriptors.map(({ id, name }) => makeAudioFile(name, id === 'lead' ? reference : id === 'room' ? room : original)));
		},
		prepareBatchSaveTarget: (_id: string, index: number) => ({ id: String(index), name: 'Output.wav' }),
		releaseSaveTarget() {},
	} as unknown as SessionOptions['fileService'];
	const parent = {
		actions: { macros: { library: { list: () => [] } } },
		engine: { async decodeAudioData(bytes: ArrayBuffer, { sampleRate }: { sampleRate: number }) {
			decodedRates.push(sampleRate);
			const converter = createSampleRateConverter(rate, sampleRate, 1);
			let pcm: Float32Array | undefined;
			try {
				await streamWavBlobPcm(new Blob([bytes]), {
					onChunk(channels: readonly Float32Array[]) { pcm = converter.push(channels)[0]; },
				});
				const tail = converter.finish(original.length * sampleRate / rate)[0]!;
				assert.ok(pcm);
				const channel = pcm.length ? pcm : tail;
				return { sampleRate, numberOfChannels: 1, getChannelData: () => channel };
			} finally { converter.close(); }
		} },
	} as unknown as BindingParent;
	let sessionIndex = 0;
	const createController = () => {
		const sampleRate = rates[sessionIndex++]!;
		const project = createSoundscaperProject({ id: 'reference-session', sampleRate,
			tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
			clips: [{ id: 'clip', sourceId: 'source', durationFrames: original.length }],
			sources: [{ id: 'source', frameCount: original.length, sampleRate, channelCount: 1 }] });
		const host = createMacroScriptHost({
			getProject: () => project, projectSampleRate: () => sampleRate,
			runEffectMacro: () => assert.fail('Unexpected effect'), runMacroCommand: () => assert.fail('Unexpected command'),
			setExactSelection: () => assert.fail('Unexpected selection'), listSavedMacros: () => [],
			beginMacroTransaction: () => ({ assertCurrent() {}, commit() {}, rollback() {} }),
			async findRepeatedSound(_options, _signal, audio) {
				assert.ok(audio);
				observed.push({ ...audio, channels: audio.channels.map(channel => channel.slice()) });
				audio.channels[0]!.fill(1);
				return { matches: [] };
			},
		});
		return { ready: Promise.resolve(), project, dispose() {}, actions: {
			project: { importFiles() {} }, timeline: { selectTrack() {}, setSelection() {} },
			macros: { library: { save() {} }, cancel: host.cancelMacroScript,
				runScript({ name, resolveAudioInput }: { name: string; resolveAudioInput?: MacroAudioInputResolver }) {
					return host.runMacroScript({ name, ...(resolveAudioInput ? { resolveAudioInput } : {}), async run(dispatch) {
						for (const key of name === 'Find lead and room' ? ['lead', 'room'] : ['lead']) {
							await dispatch('input.audio', [key]);
							await dispatch('analyze.repeatedSound', [{ referenceInput: key }]);
						}
					} });
				} },
			export: { cancel() {}, start() { return { completed: true }; } },
		} } as unknown as SessionController;
	};
	const options = { fileService, createController };
	const binding = createDesktopMacroFileBatchBinding(parent, options);
	assert.ok(binding);
	const items = rates.slice(0, 4).map((_, index) => ({ input: { id: String(index), name: `Input ${index + 1}.wav` },
		target: { batchId: 'batch', index, name: `Output ${index + 1}.wav` } }));
	const request = { macro: { kind: 'script', name: 'Find lead and room', source: "await sound.input.audio('lead'); await sound.input.audio('room');" },
		items, format: 'wav', signal: new AbortController().signal } as const;
	const first = await binding.applyToFiles(request);
	assert.deepEqual(first.map(row => row.status), createFixtureArray(4, () => 'completed'));
	assert.equal(picks, 2);
	assert.deepEqual(observed.slice(0, 4).map(input => input.channels), [[original], [room], [original], [room]]);
	assert.equal(observed[4]?.channels[0]?.length, original.length * 2);
	assert.equal(observed[5]?.channels[0]?.length, room.length * 2);
	assert.deepEqual(observed.slice(6, 8), observed.slice(4, 6));
	assert.deepEqual(decodedRates, [rate, rate, 96_000, 96_000]);
	reference = revised;
	assert.ok((await binding.applyToFiles({ ...request, items: items.slice(0, 2) })).every(row => row.status === 'completed'));
	assert.equal(picks, 4);
	assert.deepEqual(decodedRates, [rate, rate, 96_000, 96_000, rate, rate]);
	assert.deepEqual(observed.slice(8, 12).map(input => input.channels), [[revised], [room], [revised], [room]]);
	let customCalls = 0;
	assert.ok((await binding.applyToFiles({ ...request, macro: { ...request.macro, name: 'Find lead' }, items: items.slice(0, 2),
		async resolveAudioInput(_key, sampleRate) {
			return { name: 'Supplied', sampleRate, channels: [Float32Array.of(++customCalls)] };
		} })).every(row => row.status === 'completed'));
	assert.equal(customCalls, 2);
	assert.deepEqual(observed.slice(12).map(input => input.channels[0]![0]), [1, 2]);
	assert.equal(picks, 4);
	await binding.drain();
});
