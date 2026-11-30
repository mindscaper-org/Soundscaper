/* SPDX-License-Identifier: AGPL-3.0-only */

import { midiBuiltinChannelCount, midiPanGains } from '../common/editor/engine/midi-channel-pan.ts';
import { compileMidiExpression, midiExpressionStateIndex, type MidiExpressionState } from '../common/editor/engine/midi-expression.ts';
import { splitMidiInstrumentPorts } from '../common/editor/engine/midi-instrument-ports.ts';
import type { MidiClipData } from '../common/editor/midi-model.ts';
import type { AudioClipLeaf, AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import type { LegacyMidiClipTiming } from './tracktion-legacy-midi-timing.ts';

export interface LegacyMidiPort {
	readonly score: MidiClipData;
	readonly mix: ReadonlyMap<number, string> | undefined;
}

export function legacyMidiPorts(score: MidiClipData, clip: AudioClipLeaf, source: AudioSourceLeaf,
	timing: LegacyMidiClipTiming): readonly LegacyMidiPort[] {
	const pan = source.channelCount === 2 && midiBuiltinChannelCount(score) === 2;
	return splitMidiInstrumentPorts(score).map(part => ({ score: part, mix: legacyMidiChannelMix(part, clip, pan, timing) }));
}

/** Compile only the controls that need a sample-domain stage after 4OSC. */
function legacyMidiChannelMix(score: MidiClipData, clip: AudioClipLeaf, pan: boolean,
	{ framesPerSecond, offset }: LegacyMidiClipTiming): ReadonlyMap<number, string> | undefined {
	const events = score.interchange?.events.filter(event => {
		if ((event.status & 0xf0) !== 0xb0) return false;
		const controller = event.data[0];
		return controller === 7 || controller === 11 || controller === 121 || (pan && controller === 10);
	});
	if (!pan && !events?.length) return undefined;

	const timelines = compileMidiExpression(events ?? []);
	const mixes = new Map<number, string>();
	for (const channel of new Set(score.notes.map(note => note.channel))) {
		const points = mixPoints(timelines[channel]!.states, clip, framesPerSecond, pan);
		if (points.length === 1 && points[0]!.left === 1 && points[0]!.right === 1) continue;
		const curve = (name: string, side: 'left' | 'right') =>
			element(name, {}, points.map(point => element('POINT', { time: point.time, value: point[side] })).join('\n'));
		mixes.set(channel, element('SOUNDSCAPERMIDIMIX', { sourceOffset: offset },
			curve('LEFT', 'left') + curve('RIGHT', 'right')));
	}
	return mixes.size ? mixes : undefined;
}

function mixPoints(states: readonly MidiExpressionState[], clip: AudioClipLeaf, rate: number, pan: boolean) {
	const start = clip.sourceStartFrame;
	const end = start + clip.sourceDurationFrames;
	const points: { time: number; left: number; right: number }[] = [];
	for (let index = midiExpressionStateIndex(states, start); index < states.length; ++index) {
		const state = states[index]!;
		if (state.frame >= end) break;
		if (state.frame === states[index + 1]?.frame) continue;
		const level = state.volume * state.expression;
		const [leftGain, rightGain] = pan ? midiPanGains(state.pan) : [1, 1];
		const point = { time: Math.max(0, state.frame - start) / rate, left: level * leftGain, right: level * rightGain };
		const previous = points.at(-1);
		if (previous?.left !== point.left || previous.right !== point.right) points.push(point);
	}
	return points;
}
