/* SPDX-License-Identifier: AGPL-3.0-only */

import { autoTuneControlNotes } from '../common/editor/first-party-effects/auto-tune/project-control.ts';
import { projectDurationFrames } from '../common/editor/project.js';
import type { SoundscaperProject } from './editor-project-validation.ts';

type PitchAttributes = Readonly<Record<string, string | number>>;
export type TracktionPitchGuide = (controlTrackId: string) => PitchAttributes;

export function createTracktionPitchGuide(project: SoundscaperProject, playbackRate: number): TracktionPitchGuide {
	const compiled = new Map<string, PitchAttributes>();
	return controlTrackId => {
		if (!controlTrackId) return {};
		const cached = compiled.get(controlTrackId);
		if (cached) return cached;
		const frames = Math.max(1, Math.ceil(projectDurationFrames(project) / playbackRate));
		const notes = autoTuneControlNotes(project, controlTrackId, 0, frames, project.sampleRate / playbackRate);
		const recordBytes = 17;
		const bytes = new Uint8Array(notes.length * recordBytes);
		const data = new DataView(bytes.buffer);
		for (const [index, { startFrame, endFrame, pitch }] of notes.entries()) {
			const offset = index * recordBytes;
			data.setBigUint64(offset, BigInt(startFrame), true);
			data.setBigUint64(offset + 8, BigInt(endFrame), true);
			data.setUint8(offset + 16, pitch);
		}
		let binary = '';
		for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
		const attributes = { soundscaperPitchGuideRate: project.sampleRate, soundscaperPitchGuide: btoa(binary) };
		compiled.set(controlTrackId, attributes);
		return attributes;
	};
}
