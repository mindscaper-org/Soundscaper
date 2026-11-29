/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';

import { createMidiClip, createMidiTrack } from '../../../src/common/editor/midi-factory.ts';
import { createAudioSource } from '../../../src/common/editor/project-media-factory.ts';
import { exportScapeProject } from '../../../src/common/editor/scape-project.js';
import { createProjectStore } from '../../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';

export async function legacyMidiArchive({ pitchBend = false, compoundMeter = false, timingChanges = false,
	linkSpeed = false } = {}): Promise<Blob> {
	const sampleRate = 48_000, frameCount = 36_000, chunkFrames = 12_000;
	const source = createAudioSource({ id: 'notes-pcm', name: 'Archived MIDI fallback', storageKey: 'notes-pcm',
		sampleRate, channelCount: 1, frameCount, chunkFrames });
	const clip = createMidiClip({ id: 'keys-clip', title: 'Editable notes', sourceId: source.id, timelineStartFrame: 12_000,
		sourceStartFrame: 6_000, sourceDurationFrames: 30_000, durationFrames: linkSpeed ? 15_000 : 30_000, compactScore: true,
		...(linkSpeed && { speedRatio: 2, linkPitchAndTempo: true }),
		...(pitchBend ? { interchange: {
			events: [{ frame: 18_000, status: 0xe1, data: [127, 127] }],
			tempos: [{ frame: 0, bpm: 120 }],
			signatures: [{ frame: 0, numerator: 4, denominator: 4 }],
		} } : timingChanges ? { interchange: {
			events: [],
			tempos: [{ frame: 0, bpm: 120 }, { frame: 12_000, bpm: 60 }],
			signatures: [{ frame: 0, numerator: 4, denominator: 4 }, { frame: 12_000, numerator: 3, denominator: 8 }],
		} } : {}),
		notes: [{ id: 'a', pitch: 69, startFrame: 12_000, durationFrames: 12_000, channel: 1, velocity: 100 },
			...(timingChanges ? [{ id: 'b', pitch: 81, startFrame: 30_000, durationFrames: 4_800, channel: 1, velocity: 100 }] : [])] });
	const track = createMidiTrack({ id: 'keys', name: 'Legacy keys', instrument: 'sine', clipIds: [clip.id] });
	const project = createSoundscaperProject({ title: 'Legacy MIDI', sources: [source], tracks: [track], clips: [clip],
		...(compoundMeter && { tempo: { bpm: 120, timeSignature: { numerator: 6, denominator: 8 } } }),
		...(timingChanges && {
			tempoMap: { events: [{ id: 'normal', beat: 0, bpm: 120 }, { id: 'slower', beat: { num: 3, den: 4 }, bpm: 90 }] },
			signatureMap: { events: [{ id: 'quarter', bar: 0, numerator: 1, denominator: 4 },
				{ id: 'compound', bar: 1, numerator: 6, denominator: 8 }] },
		}),
	});
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: `tracktion-midi-${crypto.randomUUID()}` });
	try {
		const writer = await store.beginSourceWrite(source.id, {
			name: source.name, mimeType: 'audio/wav', sampleRate, channelCount: 1, chunkFrames,
		});
		for (let frame = 0; frame < frameCount; frame += chunkFrames) await writer.write([new Float32Array(chunkFrames)]);
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		if (!blob) throw new Error('Could not export the legacy MIDI project fixture.');
		return blob;
	} finally { await store.close(); }
}

export function assertTone(pcm: Buffer, start: number, length: number, frequency: number): void {
	let peak = 0;
	let crossings = 0;
	let previous = 0;
	for (let frame = start; frame < start + length; ++frame) {
		const sample = pcm.readInt16LE(frame * 4);
		peak = Math.max(peak, Math.abs(sample));
		if (sample > 0 && previous <= 0) ++crossings;
		previous = sample;
	}
	assert.ok(peak > 256, `Expected a sounding Tracktion instrument, peak was ${peak}.`);
	assert.ok(Math.abs(crossings - frequency * length / 48_000) <= 1, `Unexpected pitch, ${crossings} positive crossings.`);
}
