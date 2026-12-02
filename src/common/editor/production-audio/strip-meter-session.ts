/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	readClosedDomainArray,
	readClosedDomainField,
	readClosedDomainRecord,
} from '../../foundation/closed-domain-value.ts';
import { canonicalStripRefKey, normalizeStripRef } from '../parameter-address.ts';
import type { StripRef } from '../parameter-address.ts';

export interface StripChannelMeterSnapshot {
	readonly label: string;
	readonly peak: number;
	readonly rms: number;
}

export interface StripMeterSnapshot {
	readonly strip: StripRef;
	readonly sequence: number;
	readonly channelCount: number;
	readonly channels: readonly StripChannelMeterSnapshot[];
	readonly correlation: number | null;
	readonly phaseDegrees: number | null;
}

export interface StripMeterUpdate {
	readonly channels: readonly Float32Array[];
	readonly channelLabels: readonly string[];
}

export interface SessionStripMeterStore {
	update(strip: unknown, input: unknown): StripMeterSnapshot;
	get(strip: unknown): StripMeterSnapshot | null;
	snapshot(): readonly StripMeterSnapshot[];
	reset(): void;
}

const MAXIMUM_CHANNELS = 32;
const MAXIMUM_SESSION_STRIPS = 128;
const MAXIMUM_METER_FRAMES = 65_536;

export const METER_SESSION_POLICY = deepFreeze({
	authority: 'runtime-session',
	lifecycle: 'project-or-runtime-reset',
	scheduling: 'shared-budgeted-tick',
	projectFields: [] as readonly string[],
	historyFields: [] as readonly string[],
	exportTransforms: [] as readonly string[],
});

/**
 * Create bounded ephemeral meter state. The store has no timer, document port,
 * history port, or export port; a shared scheduler decides when `update` runs.
 */
export function createSessionStripMeterStore(optionsValue: unknown = {}): SessionStripMeterStore {
	const options = readClosedDomainRecord(
		optionsValue,
		'session strip meter options',
		['maximumStrips', 'maximumFramesPerUpdate'],
		[],
	);
	const maximumStrips = boundedInteger(
		optionalField(options, 'maximumStrips', 'session strip meter options') ?? MAXIMUM_SESSION_STRIPS,
		'session strip meter maximum strips',
		1,
		MAXIMUM_SESSION_STRIPS,
	);
	const maximumFramesPerUpdate = boundedInteger(
		optionalField(options, 'maximumFramesPerUpdate', 'session strip meter options') ?? MAXIMUM_METER_FRAMES,
		'session strip meter maximum frames per update',
		1,
		MAXIMUM_METER_FRAMES,
	);
	const states = new Map<string, StripMeterSnapshot>();
	let sequence = 0;
	let published: readonly StripMeterSnapshot[] | null = null;

	return Object.freeze({
		update(stripValue: unknown, inputValue: unknown): StripMeterSnapshot {
			const strip = normalizeStripRef(stripValue);
			const input = normalizeUpdate(inputValue, maximumFramesPerUpdate);
			const snapshot = calculateSnapshot(strip, input, sequence += 1);
			const key = canonicalStripRefKey(strip);
			states.delete(key);
			states.set(key, snapshot);
			published = null;
			while (states.size > maximumStrips) {
				const oldest = states.keys().next().value as string | undefined;
				if (oldest === undefined) break;
				states.delete(oldest);
			}
			return snapshot;
		},
		get(stripValue: unknown): StripMeterSnapshot | null {
			return states.get(canonicalStripRefKey(normalizeStripRef(stripValue))) ?? null;
		},
		snapshot(): readonly StripMeterSnapshot[] {
			published ??= Object.freeze([...states.values()]);
			return published;
		},
		reset(): void {
			states.clear();
			sequence = 0;
			published = null;
		},
	});
}

function normalizeUpdate(value: unknown, maximumFrames: number): StripMeterUpdate {
	const record = readClosedDomainRecord(value, 'strip meter update', ['channels', 'channelLabels']);
	const channelValues = readClosedDomainArray(
		readClosedDomainField(record, 'channels', 'strip meter update'),
		'strip meter channels',
		1,
		MAXIMUM_CHANNELS,
	);
	let frameCount: number | null = null;
	const channels = channelValues.map((channel, index) => {
		if (!(channel instanceof Float32Array)) {
			throw new TypeError(`strip meter channels[${String(index)}] must be Float32 PCM.`);
		}
		if (channel.length < 1 || channel.length > maximumFrames) {
			throw new RangeError(`strip meter channels may contain at most ${String(maximumFrames)} frames.`);
		}
		if (frameCount === null) frameCount = channel.length;
		else if (channel.length !== frameCount) throw new RangeError('Strip meter channels must be aligned.');
		for (let frame = 0; frame < channel.length; frame += 1) {
			if (!Number.isFinite(channel[frame])) throw new RangeError('Strip meter PCM samples must be finite.');
		}
		return channel;
	});
	const labelValues = readClosedDomainArray(
		readClosedDomainField(record, 'channelLabels', 'strip meter update'),
		'strip meter channel labels',
		channels.length,
		channels.length,
	);
	const channelLabels = labelValues.map((value, index) => stableLabel(
		value,
		`strip meter channel label ${String(index + 1)}`,
	));
	if (new Set(channelLabels).size !== channelLabels.length) {
		throw new RangeError('Strip meter channel labels must be unique.');
	}
	return Object.freeze({ channels: Object.freeze(channels), channelLabels: Object.freeze(channelLabels) });
}

function calculateSnapshot(strip: StripRef, input: StripMeterUpdate, sequence: number): StripMeterSnapshot {
	const [left, right] = input.channels;
	const stereo = input.channels.length === 2 && ordinaryFixedPcm(left) && ordinaryFixedPcm(right) ? measureStereo(left, right) : null;
	const channels = input.channels.map((channel, channelIndex) => {
		const levels = stereo?.levels[channelIndex] ?? measureChannel(channel);
		return Object.freeze({ label: input.channelLabels[channelIndex]!, ...levels });
	});
	const correlation = stereo ? stereo.correlation : stereoCorrelation(input.channels);
	return deepFreeze({
		strip,
		sequence,
		channelCount: channels.length,
		channels,
		correlation,
		phaseDegrees: correlation === null ? null : normalizedPhaseDegrees(correlation),
	});
}

function ordinaryFixedPcm(channel: Float32Array | undefined): channel is Float32Array {
	if (!channel || !ArrayBuffer.isView(channel) || Object.getPrototypeOf(channel) !== Float32Array.prototype
		|| Object.hasOwn(channel, 'buffer') || Object.hasOwn(channel, 'length')) return false;
	const buffer = channel.buffer;
	return buffer instanceof ArrayBuffer && Object.getPrototypeOf(buffer) === ArrayBuffer.prototype
		&& !Object.hasOwn(buffer, 'resizable') && !(buffer as ArrayBuffer & { readonly resizable?: boolean }).resizable;
}

function measureChannel(channel: Float32Array): Pick<StripChannelMeterSnapshot, 'peak' | 'rms'> {
	let peak = 0, squares = 0;
	for (let frame = 0; frame < channel.length; frame += 1) {
		const sample = channel[frame]!;
		peak = Math.max(peak, Math.abs(sample));
		squares += sample * sample;
	}
	return { peak, rms: Math.sqrt(squares / channel.length) };
}

function measureStereo(left: Float32Array, right: Float32Array) {
	const frames = left.length;
	let leftPeak = 0, rightPeak = 0, leftSquares = 0, rightSquares = 0, cross = 0;
	for (let frame = 0; frame < frames; frame += 1) {
		const l = left[frame]!, r = right[frame]!;
		leftPeak = Math.max(leftPeak, Math.abs(l));
		rightPeak = Math.max(rightPeak, Math.abs(r));
		leftSquares += l * l;
		rightSquares += r * r;
		cross += l * r;
	}
	return {
		levels: [{ peak: leftPeak, rms: Math.sqrt(leftSquares / frames) }, { peak: rightPeak, rms: Math.sqrt(rightSquares / frames) }],
		correlation: correlationOf(cross, leftSquares, rightSquares),
	};
}

export function stereoCorrelation(channels: readonly Float32Array[]): number | null {
	const left = channels[0];
	const right = channels[1];
	if (!left || !right) return null;
	let cross = 0;
	let leftSquares = 0;
	let rightSquares = 0;
	for (let frame = 0; frame < left.length; frame += 1) {
		const leftSample = left[frame]!;
		const rightSample = right[frame]!;
		cross += leftSample * rightSample;
		leftSquares += leftSample * leftSample;
		rightSquares += rightSample * rightSample;
	}
	return correlationOf(cross, leftSquares, rightSquares);
}

function correlationOf(cross: number, leftSquares: number, rightSquares: number): number | null {
	const denominator = Math.sqrt(leftSquares * rightSquares);
	if (denominator === 0) return null;
	return Math.max(-1, Math.min(1, cross / denominator));
}

function normalizedPhaseDegrees(correlation: number): number {
	const degrees = Math.acos(correlation) * 180 / Math.PI;
	if (Math.abs(degrees) < 1e-12) return 0;
	if (Math.abs(degrees - 90) < 1e-12) return 90;
	if (Math.abs(degrees - 180) < 1e-12) return 180;
	return degrees;
}

function optionalField(
	record: Readonly<Record<string, unknown>>,
	field: string,
	name: string,
): unknown {
	return Object.hasOwn(record, field) ? readClosedDomainField(record, field, name) : undefined;
}

function boundedInteger(value: unknown, name: string, minimum: number, maximum: number): number {
	if (!Number.isSafeInteger(value) || Object.is(value, -0) || Number(value) < minimum || Number(value) > maximum) {
		throw new RangeError(`${name} must be an integer from ${String(minimum)} through ${String(maximum)}.`);
	}
	return Number(value);
}

function stableLabel(value: unknown, name: string): string {
	if (typeof value !== 'string' || value.length < 1 || value.length > 32 || value.trim() !== value) {
		throw new RangeError(`${name} must contain 1 through 32 canonical characters.`);
	}
	return value;
}

function deepFreeze<T>(value: T): T {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
	for (const child of Object.values(value)) deepFreeze(child);
	return Object.freeze(value);
}
