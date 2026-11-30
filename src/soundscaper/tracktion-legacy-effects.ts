/* SPDX-License-Identifier: AGPL-3.0-only */

import { liveParamRanges, validateLiveParamRanges } from '../common/editor/audacity-effects/live-capabilities.js';
import { normalizeAudacityEffectParams } from '../common/editor/audacity-effects/manifest.js';
import { effectSignalChannelCount } from '../common/editor/effect-signal-width.ts';
import { AUDIO_EFFECT_DEFINITIONS, rackTailFrames } from '../common/editor/effects.js';
import { effectGraphKey } from '../common/editor/engine/effect-rack-node-registry.ts';
import { BITCRUSHER_DITHER_MODES, BITCRUSHER_INTERPOLATION_MODES, BITCRUSHER_EFFECT_DEFINITION,
	BITCRUSHER_MAXIMUM_BITS, BITCRUSHER_MINIMUM_BITS, BITCRUSHER_MAXIMUM_DOWNSAMPLING } from '../common/editor/first-party-effects/bitcrusher/definition.js';
import { standardDelayCapacityFrames } from '../common/editor/first-party-effects/standard/delay-definition.ts';
import { isStandardFilterEffect, normalizeStandardFilterParams,
	type StandardFilterEffectType } from '../common/editor/first-party-effects/standard/filters-definition.ts';
import { normalizeStandardModulationParams,
	STANDARD_MODULATION_EFFECT_DEFINITIONS } from '../common/editor/first-party-effects/standard/modulation-definition.ts';
import type { StripRef } from '../common/editor/parameter-address.ts';
import type { AudioClipLeaf } from '../common/editor/project-media-types.ts';
import { isTracktionResonantFilter, tracktionFilterToken } from './tracktion-filter-contract.ts';
import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { legacyFaderPosition } from './tracktion-legacy-automation.ts';
import { element, tracktionPluginCpuKey } from './tracktion-legacy-edit-xml.ts';
import { legacyTracktionParametricEq } from './tracktion-legacy-parametric-eq.ts';
import { tracktionNoiseProfileAttributes } from './tracktion-noise-profile.ts';
import type { TracktionPitchGuide } from './tracktion-pitch-guide.ts';
import { isTracktionRackSettingsType, tracktionRackEffectId, tracktionRackPluginTypes, tracktionRackSettings, type TracktionRackSettingsType } from './tracktion-rack-settings-contract.ts';
import type { TracktionDetector } from './tracktion-legacy-sidechains.ts';

interface StripRackControls {
	readonly strip: StripRef;
	readonly cpuProfileScope?: 'track' | 'master' | 'group' | 'send';
	readonly signalChannels: number;
	readonly declaredChannels: number;
	detectorFor(effectId: unknown): TracktionDetector | undefined;
	automationFor(effectId: string): string | undefined;
	readonly pitchGuide: TracktionPitchGuide;
	readonly installedEffect: ((effect: RackEffect, id: number, mapping?: ChannelMapping) => string) | undefined;
	readonly denoise: DenoiseInsert | undefined;
}

type RackEffect = Readonly<Record<string, unknown>>;
type ChannelMapping = Readonly<Record<string, string>>;
export type DenoiseInsert = (id: number, channels: number, mapping?: ChannelMapping) => string;
type RackOwner = Readonly<{ effectsActive?: boolean; effects: readonly RackEffect[] }>;
const preserveChannels = { soundscaperPreserveChannels: true } as const;

function activeEffect({ enabled, bypassed, type, params }: RackEffect): boolean {
	return enabled !== false && bypassed !== true && (type !== 'reverb' || rackParams(params).mix !== 0);
}

function rackParams(value: unknown): RackEffect {
	return value && typeof value === 'object' ? value as RackEffect : {};
}

/** Negotiate channel widths in rack order, including a convolution insert's stereo output. */
export function tracktionRackOutputWidth(owner: RackOwner | undefined, incoming: number, declared: number): number {
	if (owner?.effectsActive === false) return incoming;
	let output = incoming;
	for (const stage of rackStages(owner?.effects.filter(activeEffect) ?? [], incoming, declared)) output = stage.output;
	return output;
}

export function legacyTracktionEffects(effects: readonly RackEffect[], active: boolean,
	nextId: () => number, sampleRate: number, controls: StripRackControls): string[] {
	if (!active) return [];
	const rack = effects.filter(activeEffect);
	checkRackWidth(rack, Math.max(controls.signalChannels, controls.declaredChannels));
	const plugins = effectPlugins(rack, nextId, sampleRate, controls);
	const { cpuProfileScope, strip } = controls;
	if (!cpuProfileScope) return plugins;
	const owner = 'id' in strip ? strip.id : null;
	return plugins.map((plugin, index) => {
		const id = rack[index]?.id;
		return typeof id === 'string' && id ? tracktionPluginCpuKey(plugin, effectGraphKey(cpuProfileScope, owner, id)) : plugin;
	});
}

function channelMode({ type, params }: RackEffect): 'speakers' | 'discrete' | 'output' | undefined {
	if (type === 'reverb') return undefined;
	if (type === 'delay') {
		const settings = params as Readonly<{ mix?: unknown }> | undefined;
		return bounded(settings?.mix, 0.25, 1) > 0 ? 'speakers' : undefined;
	}
	if (type === 'gate' || type === 'limiter') return 'output';
	if (type === 'eq' || type === 'compressor') return 'speakers';
	if (type === 'native-plugin' || type === 'ai-denoise' || type === 'bitcrusher' || type === 'tremolo' || type === 'audacity-echo'
		|| isTracktionRackSettingsType(type) || (typeof type === 'string' && isStandardFilterEffect(type))) return 'discrete';
	return undefined;
}

function* rackStages(effects: readonly RackEffect[], incoming: number, declared?: number) {
	let signal = incoming;
	let target = declared;
	for (const effect of effects) {
		const params = rackParams(effect.params);
		const mode = channelMode(effect);
		const input = mode ? target ?? signal : signal;
		const output = effectSignalChannelCount({ type: effect.type, params }, input);
		const mapping = mode && input !== signal ? effectChannelMapping(mode, signal, input) : undefined;
		yield { effect, params, incoming: signal, output, mapping };
		signal = output;
		if (target !== undefined && effect.type === 'reverb') target = Math.max(target, output);
	}
}

function effectChannelMapping(mode: NonNullable<ReturnType<typeof channelMode>>, incoming: number, declared: number): ChannelMapping {
	// A self-keyed Gate or Limiter detects the full input before remapping its output.
	if (mode === 'output') return { soundscaperRackOutput: `${incoming}:${declared}` };
	if (Math.max(incoming, declared) > 2) {
		const layout = `${incoming}:${declared}`;
		return mode === 'speakers' ? { soundscaperSpeakerMix: layout } : { soundscaperRackInput: layout };
	}
	if (declared === 2) return { soundscaperRackInput: mode === 'speakers' ? 'LL' : 'L-' };
	return { soundscaperRackInput: mode === 'speakers' ? 'F' : 'L' };
}

export function legacyTracktionClipRack(clip: AudioClipLeaf, nextId: () => number, sampleRate: number, channelCount: number,
	installedEffect?: StripRackControls['installedEffect'], clipDetectors?: ReadonlyMap<string, TracktionDetector>,
	pitchGuide?: TracktionPitchGuide, denoise?: DenoiseInsert) {
	const effects = clip.effectsActive === false ? [] : (clip.effects ?? []).filter(activeEffect);
	if (!clip.inverted && !effects.length) return undefined;
	checkRackWidth(effects, channelCount);
	const plugins = clip.inverted ? [polarity(nextId(), channelCount)] : [];
	plugins.push(...effectPlugins(effects, nextId, sampleRate, undefined, installedEffect, channelCount, clip.id, clipDetectors, pitchGuide, denoise));
	const tail = clip.gain === 0 ? 0 : rackTailFrames(effects, sampleRate) / sampleRate;
	return { plugins, tail };
}

function effectPlugins(effects: readonly RackEffect[], nextId: () => number, sampleRate: number, controls?: StripRackControls,
	installedEffect = controls?.installedEffect, initialChannels = controls?.signalChannels ?? 2, clipId?: string,
	clipDetectors?: ReadonlyMap<string, TracktionDetector>, pitchGuide = controls?.pitchGuide, denoise = controls?.denoise) {
	return Array.from(rackStages(effects, initialChannels, controls?.declaredChannels), ({ effect, params: values, incoming, output: signalChannels, mapping }) => {
		const { id, type } = effect;
		if (type === 'native-plugin' && installedEffect) return installedEffect(effect, nextId(), mapping);
		if (type === 'ai-denoise' && denoise) return denoise(nextId(), signalChannels, mapping);
		if (type === 'audacity-invert') return polarity(nextId(), signalChannels);
		if (type === 'gate') return gate(values, nextId(), incoming, controls?.detectorFor(id), mapping);
		if (type === 'bitcrusher') return bitcrusher(values, nextId(), signalChannels, mapping);
		if (type === 'tremolo') return tremolo(values, nextId(), signalChannels, mapping);
		if (type === 'audacity-echo') return audacityEcho(values, nextId(), signalChannels, mapping);
		if (isTracktionRackSettingsType(type) && typeof id === 'string') {
			const owner = controls?.strip ?? { kind: 'clip', id: clipId ?? '' };
			const rackId = tracktionRackEffectId(owner.kind, 'id' in owner ? owner.id : null, id);
			const detector = type === 'audacity-auto-duck'
				? controls?.detectorFor(id) ?? clipDetectors?.get(String(rackParams(effect.context).controlTrackId ?? '')) : undefined;
			if (type === 'audacity-auto-duck' && !detector) throw new UnsupportedTracktionProjection('Auto Duck requires a valid control track or detector route.');
			return type === 'limiter' ? savedLimiter(values, nextId(), incoming, rackId, controls?.detectorFor(id), mapping)
				: configuredInsert(type, effect, nextId(), signalChannels, sampleRate, rackId, mapping, controls?.automationFor(id), detector, pitchGuide);
		}
		if (type === 'eq' && typeof id === 'string') return legacyTracktionParametricEq(values, nextId(), signalChannels,
			controls?.strip ?? { kind: 'clip', id: clipId ?? '' }, id, mapping);
		if (type === 'delay') return element('PLUGIN', {
			type: 'delay', id: nextId(), enabled: true, ...preserveChannels, ...mapping,
			...(signalChannels > 2 && { soundscaperDelayChannels: signalChannels }),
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
		if (typeof type === 'string' && isStandardFilterEffect(type)) return standardFilter(type, values, nextId(), sampleRate, mapping);
		throw new UnsupportedTracktionProjection('This Soundscaper project uses plug-in or effect state that Tracktion project conversion does not support yet.');
	});
}

function checkRackWidth(effects: readonly RackEffect[], channelCount: number): void {
	if (channelCount > 2 && !effects.every(({ type }) => type !== 'compressor' && type !== 'reverb' && (type === 'audacity-invert' || type === 'delay'
		|| type === 'gate' || type === 'bitcrusher' || type === 'tremolo' || type === 'audacity-echo' || type === 'eq'
		|| isTracktionRackSettingsType(type) || isTracktionResonantFilter(type) || (typeof type === 'string' && isStandardFilterEffect(type))))) {
		throw new UnsupportedTracktionProjection('This Soundscaper effect rack requires multichannel plug-in processing.');
	}
}

function polarity(id: number, channelCount: number): string {
	return element('PLUGIN', { type: 'volume', id, enabled: true, volume: legacyFaderPosition(1),
		polarity: true, ignoreVca: true, soundscaperPanChannels: Math.max(2, channelCount), ...preserveChannels });
}

function bitcrusher(values: Readonly<Record<string, unknown>>, id: number, channelCount: number, mapping?: ChannelMapping): string {
	const { defaults } = BITCRUSHER_EFFECT_DEFINITION;
	const mode = (choices: readonly string[], value: unknown) => Math.max(0, choices.indexOf(String(value)));
	return element('PLUGIN', { type: 'soundscaperBitcrusher', id, enabled: true, ...preserveChannels, ...mapping,
		soundscaperBitcrusherChannels: channelCount, soundscaperResetOnPlayheadJump: true,
		bitDepth: Math.round(bounded(values.bitDepth, defaults.bitDepth, BITCRUSHER_MAXIMUM_BITS, BITCRUSHER_MINIMUM_BITS)),
		downsampling: bounded(values.downsampling, defaults.downsampling, BITCRUSHER_MAXIMUM_DOWNSAMPLING, 1),
		mix: bounded(values.mix, defaults.mix, 100),
		dither: mode(BITCRUSHER_DITHER_MODES, values.dither), interpolation: mode(BITCRUSHER_INTERPOLATION_MODES, values.interpolation),
	});
}

function tremolo(values: Readonly<Record<string, unknown>>, id: number, channelCount: number, mapping?: ChannelMapping): string {
	try {
		const { waveform, frequency, depth, phase } = normalizeStandardModulationParams('tremolo', values);
		return element('PLUGIN', { type: 'soundscaperTremolo', id, enabled: true, ...preserveChannels, ...mapping,
			soundscaperTremoloChannels: channelCount, soundscaperResetOnPlayheadJump: true, frequency, depth, phase,
			waveform: STANDARD_MODULATION_EFFECT_DEFINITIONS.tremolo.choices.waveform.options.indexOf(waveform),
		});
	} catch (error) {
		if (error instanceof RangeError) throw new UnsupportedTracktionProjection(error.message);
		throw error;
	}
}

function audacityEcho(values: Readonly<Record<string, unknown>>, id: number, channelCount: number, mapping?: ChannelMapping): string {
	try {
		const type = 'audacity-echo';
		const settings = normalizeAudacityEffectParams(type, values) as Readonly<Record<string, unknown>>;
		validateLiveParamRanges({ type, paramRanges: liveParamRanges(type) }, settings);
		return element('PLUGIN', { type: 'delay', id, enabled: true, ...preserveChannels, ...mapping,
			soundscaperEcho: true, soundscaperResetOnPlayheadJump: true, soundscaperDelayChannels: channelCount,
			soundscaperDelaySeconds: Number(settings.delaySeconds), soundscaperDelayFeedback: Number(settings.decay),
		});
	} catch (error) {
		if (error instanceof RangeError) throw new UnsupportedTracktionProjection(error.message);
		throw error;
	}
}

function configuredInsert(type: TracktionRackSettingsType, effect: RackEffect, id: number, channels: number, sampleRate: number,
	rackId: string, mapping?: ChannelMapping, automation?: string, detector?: TracktionDetector, pitchGuide?: TracktionPitchGuide): string {
	try {
		const values = rackParams(effect.params);
		const settings = tracktionRackSettings(type, values);
		if (type === 'multi-tap-delay') standardDelayCapacityFrames(values, sampleRate, channels);
		const gate = type === 'noise-gate';
		if (gate && (settings.gateFrequency ?? 0) >= sampleRate / 2) throw new RangeError('Noise Gate frequency must be below Nyquist.');
		return element('PLUGIN', {
			type: tracktionRackPluginTypes[type], id, enabled: true, ...(type !== 'reverb' && preserveChannels), ...mapping,
			...(detector && { sidechainSourceID: detector.trackId, soundscaperProgrammeChannels: channels }),
			...(gate ? { soundscaperNoiseGate: true, soundscaperGateProgrammeChannels: channels }
				: { [type === 'audacity-bass-treble' ? 'soundscaperToneChannels' : 'soundscaperFilterChannels']: channels }),
			...(type === 'audacity-noise-reduction' && tracktionNoiseProfileAttributes(effect.context)),
			...(type === 'auto-tune' && pitchGuide?.(String(values.controlTrackId ?? ''))),
			soundscaperResetOnPlayheadJump: true, soundscaperRackId: rackId, ...settings,
		}, detector ? `${sidechainWires(channels, detector) ?? ''}${automation ?? ''}` : automation);
	} catch (error) {
		if (error instanceof RangeError) throw new UnsupportedTracktionProjection(error.message);
		throw error;
	}
}

function standardFilter(type: StandardFilterEffectType, values: Readonly<Record<string, unknown>>, id: number, sampleRate: number, mapping?: ChannelMapping): string {
	try {
		const { frequency, rolloff, q, gain, filterType } = normalizeStandardFilterParams(type, sampleRate, values);
		const shapes = { 'lowpass-filter': 1, 'highpass-filter': 2, 'notch-filter': 3, 'shelf-filter': filterType === 'low' ? 4 : 5 };
		return element('PLUGIN', { type: 'lowpass', id, enabled: true, ...preserveChannels, ...mapping,
			soundscaperFilterShape: shapes[type], soundscaperFilterOrder: rolloff === undefined ? 2 : Number(rolloff) / 6,
			soundscaperFrequency: Number(frequency), soundscaperQuality: Number(q ?? 0), soundscaperFilterGain: Number(gain ?? 0),
		});
	} catch (error) {
		if (error instanceof RangeError) throw new UnsupportedTracktionProjection(error.message);
		throw error;
	}
}

function sidechainWires(programmeChannels: number, detector: TracktionDetector | undefined): string | undefined {
	return detector && element('SIDECHAINCONNECTIONS', {}, Array.from({ length: programmeChannels + detector.width }, (_, channel) =>
		element('SIDECHAINCONNECTION', { srcChan: channel, dstChan: channel })).join('\n'));
}

function savedLimiter(values: RackEffect, id: number, programmeChannels: number, rackId: string,
	detector: TracktionDetector | undefined, mapping?: ChannelMapping): string {
	return element('PLUGIN', { type: tracktionRackPluginTypes.limiter, id, enabled: true, ...preserveChannels, ...mapping,
		soundscaperProgrammeChannels: programmeChannels, ...(detector && { sidechainSourceID: detector.trackId }),
		soundscaperResetOnPlayheadJump: true, soundscaperRackId: rackId, ...tracktionRackSettings('limiter', values),
	}, sidechainWires(programmeChannels, detector));
}

function gate(values: Readonly<Record<string, unknown>>, id: number, programmeChannels: number, detector: TracktionDetector | undefined, mapping?: ChannelMapping): string {
	return element('PLUGIN', { type: 'soundscaperGate', id, enabled: true, ...preserveChannels, ...mapping,
		soundscaperGateProgrammeChannels: programmeChannels, ...(detector && { sidechainSourceID: detector.trackId }),
		threshold: bounded(values.threshold, -50, 0, -100), rangeDb: bounded(values.rangeDb, -80, 0, -100),
		attack: bounded(values.attack, .005, 1), release: bounded(values.release, .1, 3, .01), hold: bounded(values.hold, .05, 2),
	}, sidechainWires(programmeChannels, detector));
}

function bounded(value: unknown, fallback: number, maximum: number, minimum = 0): number {
	const number = typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || value === null ? Number(value) : fallback;
	return Math.max(minimum, Math.min(maximum, Number.isFinite(number) ? number : fallback));
}
