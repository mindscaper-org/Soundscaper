/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { midiProjectTiming } from '../src/common/editor/midi-project-timing.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import type { ProjectRecoveryChange } from '../src/common/editor/project-recovery-reason.ts';
import { resolveRuntimeClipProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { snapAudioEditorFrameWithProject, stepAudioEditorSnappedFrame } from '../src/common/editor/snap-grid.js';
import { digestBytes } from '../src/common/media/bytes.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';

for (const damage of ['unrelated-metadata', 'invalid-final-meter', 'invalid-final-numerator', 'invalid-tail-meters', 'invalid-first-meter', 'invalid-interior-meter',
	'duplicate-bar', 'duplicate-id', 'out-of-order-tail', 'invalid-tail-numerator', 'meter-order', 'meter-order-with-duplicate-bar',
	'meter-order-with-displaced-origin', 'meter-order-with-missing-origin'] as const) {
	void test(`A real recovered archive keeps the established Bar grid after ${damage}`, async context => {
		const sender = createSoundscaperEphemeralProjectStore();
		const recipient = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await sender.close(); await recipient.close(); });
		const sampleRate = 48_000;
		const pcm = Float32Array.of(0.125, -0.75, 0.375, -0);
		const packet = new DataView(new ArrayBuffer(4 + pcm.byteLength));
		packet.setUint32(0, pcm.length, true);
		for (const [index, sample] of pcm.entries()) packet.setFloat32(4 + index * 4, sample, true);
		const source = createAudioSource({ id: 'song', sampleRate, channelCount: 1, frameCount: pcm.length,
			contentSha256: digestBytes(new Uint8Array(packet.buffer)) });
		const clip = createAudioClip({ id: 'chorus', sourceId: source.id, durationFrames: pcm.length,
			anchor: 'musical', musicalStartBeat: { num: 6, den: 1 } });
		const track = createAudioTrack({ id: 'music', clipIds: [clip.id] });
		const base = createSoundscaperProject({ id: 'archive-trailing-meter', sampleRate, sources: [source], clips: [clip], tracks: [track] });
		const orig = [{ id: 'opening', bar: 0, numerator: 4, denominator: 4 }, { id: 'verse', bar: 1, numerator: 7, denominator: 8 },
			{ id: 'bridge', bar: 4, numerator: 5, denominator: 4 }, { id: 'ending', bar: 6, numerator: 5, denominator: 8 }];
		const project = createSoundscaperProject({ ...base,
			snap: { enabled: true, mode: 'nearest', unit: 'bar', division: 'bar' },
			selection: { startFrame: 350_000, endFrame: 350_000, trackIds: [track.id] },
			signatureMap: { events: orig },
		});
		const originalSignatures = [{ frame: 0, numerator: 4, denominator: 4 }, { frame: 96_000, numerator: 7, denominator: 8 },
			{ frame: 348_000, numerator: 5, denominator: 4 }, { frame: 588_000, numerator: 5, denominator: 8 }];
		assert.deepEqual(midiProjectTiming(project).signatures, originalSignatures);
		assert.equal(snapAudioEditorFrameWithProject(project.selection.startFrame, project), 348_000);
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
		const runtime = createSoundscaperScapeNativeRuntime();
		const exported = await runtime.exportScapeProject(project, sender);
		assert.ok(exported.blob);
		const damaged = await rewriteScapeProjectDocument(exported.blob, (document: unknown) => {
			const raw = document as { metadata: { year: unknown }; signatureMap: { events: {
				id: string; bar: number; numerator: number; denominator: number;
			}[] } };
			if (damage.startsWith('meter-order')) {
				const [opening, verse, bridge, ending] = raw.signatureMap.events;
				assert.ok(opening && verse && bridge && ending);
				if (damage === 'meter-order-with-duplicate-bar') verse.bar = bridge.bar;
				if (damage === 'meter-order-with-displaced-origin') raw.signatureMap.events = [ending, opening, verse, bridge];
				else if (damage === 'meter-order-with-missing-origin') raw.signatureMap.events = [ending, verse, bridge];
				else raw.signatureMap.events = [opening, ending, verse, bridge];
				return;
			}
			if (damage === 'unrelated-metadata') raw.metadata.year = 2026;
			else {
				const index = damage === 'invalid-first-meter' ? 0 : damage === 'invalid-interior-meter' ? 2 : 3;
				const event = raw.signatureMap.events[index]!;
				if (damage !== 'invalid-final-numerator') event.denominator = 3;
				if (damage === 'invalid-tail-meters') raw.signatureMap.events[2]!.denominator = 3;
				if (damage === 'invalid-tail-numerator' || damage === 'invalid-final-numerator') event.numerator = 0;
				if (damage === 'duplicate-id') event.id = 'verse';
				if (damage === 'duplicate-bar') event.bar = 4;
				if (damage === 'out-of-order-tail') event.bar = 3;
			}
		});
		const result = await runtime.importScapeProject(damaged, recipient, { recover: true });
		const reopened: unknown = await recipient.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(reopened.tempoMap, project.tempoMap);
		assert.deepEqual(reopened.clips, project.clips);
		assert.deepEqual(reopened.selection, project.selection);
		assert.equal(resolveRuntimeClipProjection(reopened, reopened.clips[0]!).timelineStartFrame, 144_000);
		const samples: number[] = [];
		for await (const chunk of recipient.readSourceChunks(source.storageKey)) samples.push(...chunk.channels[0]!);
		assert.deepEqual(samples, [...pcm]);
		const actual = snapAudioEditorFrameWithProject(reopened.selection.startFrame, reopened);
		const slots = damage === 'invalid-final-meter' || damage === 'invalid-final-numerator' ? [3] : damage === 'invalid-tail-meters' ? [2, 3] : [];
		const changes = result.recoveryChanges as readonly ProjectRecoveryChange[] | undefined;
		const removedMeters = changes?.filter(({ path }) => path.startsWith('signatureMap.events[')) ?? [];
		const orderRepairs = changes?.filter(({ path }) => path === 'signatureMap.events') ?? [];
		const reordered = damage === 'meter-order' || damage === 'meter-order-with-displaced-origin';
		if (damage !== 'unrelated-metadata' && !reordered && !slots.length) {
			assert.equal(actual, 384_000);
			assert.deepEqual(reopened.signatureMap, base.signatureMap);
			assert.deepEqual(removedMeters, []);
			assert.deepEqual(orderRepairs, []);
			return;
		}
		assert.equal(actual, 348_000, `the established Bar surface changed after ${damage}`);
		assert.deepEqual(orderRepairs.map(({ reasonCode }) => reasonCode), reordered ? ['data-reset'] : []);
		if (reordered) assert.match(orderRepairs[0]!.reason, /saved bar positions/u);
		assert.deepEqual(reopened.signatureMap.events, orig.slice(0, orig.length - slots.length));
		assert.deepEqual(midiProjectTiming(reopened).signatures, originalSignatures.slice(0, originalSignatures.length - slots.length));
		assert.equal(stepAudioEditorSnappedFrame(588_000, 'right', reopened.snap, reopened),
			slots.length === 1 ? 708_000 : slots.length === 2 ? 684_000 : 648_000);
		const damagedField = damage === 'invalid-final-numerator' ? 'numerator' : 'denominator';
		assert.deepEqual(removedMeters.map(({ path, reasonCode }) => [path, reasonCode]), slots.map(slot =>
			[`signatureMap.events[${String(slot)}].${damagedField}`, 'data-reset']));
	});
}
