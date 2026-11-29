/* SPDX-License-Identifier: AGPL-3.0-only */

import { createMidiPitchState } from '../common/editor/engine/midi-expression-pitch.ts';
import type { MidiFileEvent } from '../common/editor/midi-file-types.ts';
import type { AudioClipLeaf, AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function isMidiPitchWheel(event: MidiFileEvent): boolean {
	return (event.status & 0xf0) === 0xe0;
}

/** Resolve one channel's wheel and sensitivity before Tracktion starts or seeks. */
export function legacyMidiPitchCurve(events: readonly MidiFileEvent[], clip: AudioClipLeaf, source: AudioSourceLeaf): string | undefined {
	if (!events.some(isMidiPitchWheel)) return undefined;
	const pitch = createMidiPitchState();
	const start = clip.sourceStartFrame;
	const end = start + clip.sourceDurationFrames;
	const rate = source.sampleRate;
	const points = [{ frame: start, value: 0 }];
	for (const event of [...events].sort((a, b) => a.frame - b.frame)) {
		if (event.frame >= end) break;
		if (!isMidiPitchWheel(event) && (event.status & 0xf0) !== 0xb0) continue;
		const ratio = pitch.observe(event.status, event.data);
		if (ratio === null) continue;
		const value = 12 * Math.log2(ratio);
		const frame = Math.max(start, event.frame);
		const previous = points.at(-1)!;
		if (previous.frame === frame) {
			previous.value = value;
			if (points.at(-2)?.value === value) points.pop();
		} else if (previous.value !== value) points.push({ frame, value });
	}
	return element('SOUNDSCAPERMIDIBEND', { sourceOffset: start / rate },
		points.map(point => element('POINT', { time: (point.frame - start) / rate, value: point.value })).join('\n'));
}
