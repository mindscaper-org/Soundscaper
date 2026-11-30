/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MidiClipData, MidiInstrument } from '../midi-model.ts';

export interface MidiSourceRecipe { readonly data: MidiClipData; readonly instrument: MidiInstrument; readonly sampleRate: number }

export interface GeneratedMidiSource {
	readonly id: string;
	readonly midiRecipe: MidiSourceRecipe;
	readonly frameCount: number;
	readonly channelCount: number;
	readonly chunkFrames: number;
}

/** Render a standalone score while retaining the stored geometry and chunk order. */
export type RenderGeneratedMidi = (source: GeneratedMidiSource, signal?: AbortSignal) => AsyncIterable<Readonly<{
	index: number;
	frames: number;
	channels: readonly Float32Array[];
}>> | null;
