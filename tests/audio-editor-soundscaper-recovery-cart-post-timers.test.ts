/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCartPayload } from '../src/common/editor/cart-metadata.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';
import { readRiffChunks } from './helpers/read-riff-chunks.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

for (const damage of ['unrelated-metadata', 'negative-timer-value', 'invalid-timer-usage', 'multiple-timer-slots',
	'conflicting-header', 'excess-timers', 'invalid-timer-inventory', 'invalid-timer-inventory-with-conflicting-header', 'invalid-timer-row'] as const) {
	void test(`A real recovered copy exports intact CART post timers after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const pcm = createFixtureSamples(192, (index) => ((index * 17) % 97 - 48) / 64);
		const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
		packet.setUint32(0, pcm.length, true);
		for (const [index, sample] of pcm.entries()) packet.setFloat32(4 + index * 4, sample, true);
		const source = createAudioSource({ id: 'producer-voice', frameCount: pcm.length, sampleRate, channelCount: 1,
			contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
		const clip = createAudioClip({ id: 'voice-edit', sourceId: source.id, durationFrames: pcm.length });
		const track = createAudioTrack({ id: 'programme', clipIds: [clip.id] });
		const timers = [{ usage: 'PRE ', value: 16 }, { usage: 'SEC1', value: 64 }, { usage: 'INT ', value: 92 },
			{ usage: 'SEC2', value: 123 }, { usage: 'EOD ', value: 160 }];
		const project = createSoundscaperProject({ id: 'archive-cart-timer-recovery', sampleRate, masterChannels: 1,
			sources: [source], clips: [clip], tracks: [track], selection: { startFrame: 32, endFrame: 160, trackIds: [track.id] },
			metadata: { title: 'Edited scene', album: 'Programme cues', cart: { title: 'Radio continuity', cutId: 'CAM-A-004',
				classification: 'Continuity', clientId: 'Field unit', outCue: 'And now the main programme',
				levelReference: -10_000, levelReferenceScale: 32_768, postTimers: timers, tagText: 'Continuity\r\nProducer\tfield note\r\n',
			}, bext: { description: 'Programme cues', originator: 'On-set recorder', originatorReference: 'SC52-A04',
				originationDate: '2026-03-05', originationTime: '12:34:56', timeReference: '4800000' },
		}, });
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const renderDelivery = async (value: SoundscaperProject, store: typeof recipient) => {
			const input = value.sources[0];
			assert.ok(input?.kind === 'audio');
			const stored: number[] = [];
			for await (const chunk of store.readSourceChunks(input.storageKey)) stored.push(...chunk.channels[0]!);
			assert.deepEqual(stored, [...pcm]);
			const buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate });
			buffer.copyToChannel(Float32Array.from(stored), 0);
			engine.loadProject(projectForRuntimeConsumers(value), new Map([[input.id, buffer]]));
			const plan = createExportPlan(value, { format: 'bwf', range: 'selection', productName: 'Soundscaper',
				bitDepth: 24, channelCount: 1, sampleRate });
			assert.deepEqual([plan.range.startFrame, plan.range.endFrame, plan.outputFrames], [32, 160, 128]);
			const audio = await engine.renderMix({ startFrame: plan.range.startFrame, endFrame: plan.range.endFrame, includeTail: false });
			const bytes = Uint8Array.from(encodeWav(audioBufferChannels(audio), { sampleRate, bitDepth: 24, dither: false, bext: plan.bext, cart: plan.cart }));
			return readRiffChunks(bytes);
		};
		const removed = damage === 'multiple-timer-slots' ? [1, 2]
			: damage === 'negative-timer-value' || damage === 'invalid-timer-usage' || damage === 'invalid-timer-row' ? [2] : [];
		const clearedInventory = damage === 'invalid-timer-inventory';
		const retainedTimers = clearedInventory ? [] : timers.filter((_, index) => !removed.includes(index));
		const expectedProject = createSoundscaperProject({ ...project, metadata: { ...project.metadata,
			cart: { ...project.metadata.cart!, postTimers: retainedTimers },
		} });
		const golden = await renderDelivery(expectedProject, sender);
		const goldenCart = golden.get('cart');
		assert.ok(goldenCart);
		assert.deepEqual(parseCartPayload(goldenCart).postTimers, retainedTimers.slice(1).map(timer => ({ ...timer, value: timer.value - 32 })));
		assert.equal(parseCartPayload(goldenCart).cutId, 'CAM-A-004');
		assert.equal(parseCartPayload(goldenCart).levelReference, -2_560_000);
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const archive = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: { year: unknown; cart: Record<string, unknown> & { postTimers: ({ usage: string; value: number } | null)[] } } };
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				const cart = raw.metadata.cart;
				if (damage === 'invalid-timer-row') cart.postTimers[2] = null;
				else if (damage === 'invalid-timer-usage') cart.postTimers[2]!.usage = 'INVALID';
				else cart.postTimers[2]!.value = -1;
				if (damage === 'multiple-timer-slots') cart.postTimers[1]!.usage = 'INVALID';
				if (damage.endsWith('conflicting-header')) cart.levelReference = 2 ** 31;
				if (damage === 'excess-timers') cart.postTimers.push(...timers.slice(0, 4));
				if (damage.startsWith('invalid-timer-inventory')) Object.assign(cart, { postTimers: { missing: true } });
			}
		});
		const recovered = await runtime.importScapeProject(archive, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.selection, project.selection);
		assert.equal(reopened.metadata.album, project.metadata.album);
		const delivered = await renderDelivery(reopened, recipient);
		assert.deepEqual(delivered.get('data'), golden.get('data'));
		assert.deepEqual(delivered.get('bext'), golden.get('bext'));
		const timerRepairs = (recovered.recoveryChanges as readonly ProjectRecoveryChange[] | undefined)
			?.filter(({ path }) => path === 'metadata.cart.postTimers' || path.startsWith('metadata.cart.postTimers[')) ?? [];
		if (damage !== 'unrelated-metadata' && !removed.length && !clearedInventory) {
			assert.equal(reopened.metadata.cart, undefined);
			assert.equal(delivered.get('cart'), undefined);
			assert.deepEqual(timerRepairs, []);
			return;
		}
		assert.ok(delivered.has('cart'), 'The BWF must still contain the verified CART metadata');
		assert.deepEqual(delivered.get('cart'), goldenCart);
		assert.deepEqual(reopened.metadata.cart, expectedProject.metadata.cart);
		const repairedPaths = clearedInventory ? ['metadata.cart.postTimers'] : removed.map(slot => `metadata.cart.postTimers[${String(slot)}]`);
		assert.deepEqual(timerRepairs.map(({ path, reasonCode }) => [path, reasonCode]), repairedPaths.map(path => [path, 'data-reset']));
	});
}
