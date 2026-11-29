/* SPDX-License-Identifier: AGPL-3.0-only */

import { AUDIO_EFFECT_DEFINITIONS, rackTailFrames } from '../common/editor/effects.js';
import { isStandardFilterEffect, normalizeStandardFilterParams,
	type StandardFilterEffectType } from '../common/editor/first-party-effects/standard/filters-definition.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { AudioClipLeaf } from '../common/editor/project-media-types.ts';
import { isTracktionResonantFilter, tracktionFilterToken } from './tracktion-filter-contract.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { legacyFaderPosition } from './tracktion-legacy-automation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

interface StripRackControls {
	readonly strip: StripRef;
	readonly signalChannels: number;
	readonly declaredChannels: number;
	detectorFor(effectId: unknown): number | undefined;
	automationFor(effectId: string): string | undefined;
	readonly installedEffect: ((effect: RackEffect, id: number) => string) | undefined;
}

type RackEffect = Readonly<Record<string, unknown>>;
const preserveChannels = { soundscaperPreserveChannels: true } as const;

function enabledEffects(effects: readonly RackEffect[]) {
	return effects.filter(({ enabled, bypassed }) => enabled !== false && bypassed !== true);
}

export function legacyTracktionEffects(effects: readonly RackEffect[], active: boolean,
	nextId: () => number, sampleRate: number, controls: StripRackControls): string[] {
	if (!active) return [];
	const rack = enabledEffects(effects);
	if (controls.signalChannels !== controls.declaredChannels && rack.some(effectPinsStripChannels)) {
		throw new UnsupportedTracktionProjection('This Soundscaper effect rack changes the width of its routed input.');
	}
	return effectPlugins(rack, nextId, sampleRate, controls);
}

function effectPinsStripChannels({ type, params }: RackEffect): boolean {
	if (type === 'delay') {
		const settings = params as Readonly<{ mix?: unknown }> | undefined;
		return bounded(settings?.mix, 0.25, 1) > 0;
	}
	return type === 'gate' || type === 'native-plugin' || (typeof type === 'string' && isStandardFilterEffect(type));
}

export function legacyTracktionClipRack(clip: AudioClipLeaf, nextId: () => number, sampleRate: number,
	installedEffect?: StripRackControls['installedEffect']) {
	const effects = clip.effectsActive === false ? [] : enabledEffects(clip.effects ?? []);
	if (!clip.inverted && !effects.length) return undefined;
	const plugins = clip.inverted ? [polarity(nextId())] : [];
	plugins.push(...effectPlugins(effects, nextId, sampleRate, undefined, installedEffect));
	const tail = clip.gain === 0 ? 0 : rackTailFrames(effects, sampleRate) / sampleRate;
	return { plugins, tail };
}

function effectPlugins(effects: readonly RackEffect[], nextId: () => number, sampleRate: number, controls?: StripRackControls,
	installedEffect = controls?.installedEffect) {
	return effects.map((effect) => {
		const { id, type, params } = effect;
		if (type === 'native-plugin' && installedEffect) return installedEffect(effect, nextId());
		const values = params && typeof params === 'object' ? params as Readonly<Record<string, unknown>> : {};
		if (type === 'audacity-invert') return polarity(nextId());
		if (type === 'gate') return gate(values, nextId(), controls?.detectorFor(id));
		if (type === 'delay') return element('PLUGIN', {
			type: 'delay', id: nextId(), enabled: true, ...preserveChannels,
			mix: bounded(values.mix, 0.25, 1),
			soundscaperDelaySeconds: bounded(values.time ?? values.delayTime, 0.25, 5),
			soundscaperDelayFeedback: bounded(values.feedback, 0.25, 0.95),
		});
		if (isTracktionResonantFilter(type)) {
			const { defaults, ranges } = AUDIO_EFFECT_DEFINITIONS[type];
			return element('PLUGIN', { type: 'lowpass', id: nextId(), enabled: true, ...preserveChannels,
				soundscaperFilterShape: type === 'lowpass' ? 1 : 2, soundscaperFilterOrder: 2,
				...(controls && typeof id === 'string' && { soundscaperFilterId: tracktionFilterToken(controls.strip, id) }),
				soundscaperFrequency: bounded(values.frequency, defaults.frequency, Number(ranges.frequency[1]), Number(ranges.frequency[0])),
				soundscaperQuality: bounded(values.q, defaults.q, Number(ranges.q[1]), Number(ranges.q[0])),
			}, typeof id === 'string' ? controls?.automationFor(id) : undefined);
		}
		if (typeof type === 'string' && isStandardFilterEffect(type)) return standardFilter(type, values, nextId(), sampleRate);
		throw new UnsupportedTracktionProjection('This Soundscaper project uses plug-in or effect state that Tracktion project conversion does not support yet.');
	});
}

function polarity(id: number): string {
	return element('PLUGIN', { type: 'volume', id, enabled: true, volume: legacyFaderPosition(1),
		polarity: true, ignoreVca: true, soundscaperPanChannels: 2, ...preserveChannels });
}

function standardFilter(type: StandardFilterEffectType, values: Readonly<Record<string, unknown>>, id: number, sampleRate: number): string {
	try {
		const { frequency, rolloff, q, gain, filterType } = normalizeStandardFilterParams(type, sampleRate, values);
		const shapes = { 'lowpass-filter': 1, 'highpass-filter': 2, 'notch-filter': 3, 'shelf-filter': filterType === 'low' ? 4 : 5 };
		return element('PLUGIN', { type: 'lowpass', id, enabled: true, ...preserveChannels,
			soundscaperFilterShape: shapes[type], soundscaperFilterOrder: rolloff === undefined ? 2 : Number(rolloff) / 6,
			soundscaperFrequency: Number(frequency), soundscaperQuality: Number(q ?? 0), soundscaperFilterGain: Number(gain ?? 0),
		});
	} catch (error) {
		if (error instanceof RangeError) throw new UnsupportedTracktionProjection(error.message);
		throw error;
	}
}

function gate(values: Readonly<Record<string, unknown>>, id: number, detector: number | undefined): string {
	const wires = detector === undefined ? undefined : element('SIDECHAINCONNECTIONS', {},
		[0, 1, 2, 3].map(channel => element('SIDECHAINCONNECTION', { srcChan: channel, dstChan: channel })).join('\n'));
	return element('PLUGIN', { type: 'soundscaperGate', id, enabled: true,
		...(detector === undefined ? preserveChannels : { sidechainSourceID: detector }),
		threshold: bounded(values.threshold, -50, 0, -100), rangeDb: bounded(values.rangeDb, -80, 0, -100),
		attack: bounded(values.attack, .005, 1), release: bounded(values.release, .1, 3, .01), hold: bounded(values.hold, .05, 2),
	}, wires);
}

function bounded(value: unknown, fallback: number, maximum: number, minimum = 0): number {
	const number = typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || value === null ? Number(value) : fallback;
	return Math.max(minimum, Math.min(maximum, Number.isFinite(number) ? number : fallback));
}
