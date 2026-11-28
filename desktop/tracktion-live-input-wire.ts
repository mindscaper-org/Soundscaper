/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { TRACKTION_MAX_INPUT_SAMPLES, type TracktionLiveInput } from '../src/soundscaper/tracktion-live-input-contract.ts';

export interface TracktionLiveInputWireBlock {
	readonly frame: number;
	readonly frames: number;
	readonly ended: boolean;
	readonly pcm: string;
}

export function readTracktionLiveInput(value: unknown, channelCount: number): TracktionLiveInput {
	const input = readClosedDomainRecord(value, 'Tracktion live input', ['channelCount', 'sampleRate']);
	return { channelCount: requireCaptureInteger(input.channelCount, 1, channelCount),
		sampleRate: requireCaptureInteger(input.sampleRate, 8000, 192000) };
}

export function readTracktionLiveInputBlock(value: unknown, requested: number): TracktionLiveInputWireBlock {
	const input = readClosedDomainRecord(value, 'Tracktion live input block', ['frame', 'frames', 'ended', 'pcm']);
	const frame = requireCaptureInteger(input.frame, 0, Number.MAX_SAFE_INTEGER);
	const frames = requireCaptureInteger(input.frames, 0, requested);
	if (typeof input.ended !== 'boolean' || typeof input.pcm !== 'string'
		|| (frames !== 0 && frames !== requested) || (frames === 0) !== (input.pcm.length === 0)
		|| input.pcm.length > Math.ceil(TRACKTION_MAX_INPUT_SAMPLES * 4 / 3) * 4) {
		throw new TypeError('The Tracktion input block is invalid.');
	}
	return { frame, frames, ended: input.ended, pcm: input.pcm };
}

export function requireCaptureInteger(value: unknown, minimum: number, maximum: number): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
		throw new RangeError('The Tracktion input value is out of range.');
	}
	return value;
}
