/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';

import type { MixerEndpointV21 } from '../common/editor/mixer-graph-v21.ts';
import { mixerEndpointKeyV21 } from '../common/editor/mixer-signal-edge-v21.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function buildLegacyTracktionAutomation(project: SoundscaperProject, playbackRate = 1): (source: MixerEndpointV21) => string | undefined {
	const curves = new Map<string, string>();
	const tracks = new Set(project.tracks.map(({ id }) => id));
	const buses = new Set([...project.mixer.groups, ...project.mixer.sends].map(({ id }) => id));
	for (const lane of project.automationLanes) {
		const { address } = lane;
		if (address.kind !== 'strip' || address.strip.kind === 'master'
			|| (address.parameterId !== 'gain' && address.parameterId !== 'pan')) throw unsupported('target');
		const strips = address.strip.kind === 'track' ? tracks : buses;
		if (!strips.has(address.strip.id)) throw unsupported('target');
		if (lane.timebase !== 'absolute-samples') throw unsupported('timebase');
		const gain = address.parameterId === 'gain';
		if (!lane.segments.every(({ kind }) => kind === 'hold' || (!gain && kind === 'linear'))) throw unsupported('interpolation');
		const points = lane.points.map(({ position, value }, index) => {
			if (typeof position !== 'number' || position / playbackRate > 48 * 3600 * project.sampleRate) throw unsupported('position');
			const valid = gain ? value === 0 || (value >= 0.00001 && value <= 10 ** (6 / 20)) : value >= -1 && value <= 1;
			if (!valid) throw unsupported('value');
			return element('POINT', { t: position / project.sampleRate / playbackRate, v: gain ? legacyFaderPosition(value) : value,
				c: lane.segments[index]?.kind === 'hold' ? 1 : 0 });
		});
		const key = mixerEndpointKeyV21(address.strip);
		const curve = element('AUTOMATIONCURVE', { paramID: gain ? 'volume' : 'pan' }, points.join('\n'));
		const previous = curves.get(key);
		curves.set(key, previous ? `${previous}\n${curve}` : curve);
	}
	return (source) => curves.get(mixerEndpointKeyV21(source));
}

// Tracktion VolumeAndPan stores the fader position rather than linear gain.
export function legacyFaderPosition(gain: number): number {
	return gain === 0 ? 0 : Math.exp((20 * Math.log10(gain) - 6) / 20);
}

function unsupported(detail: string): Error {
	return new UnsupportedTracktionProjection(`This Soundscaper project uses automation ${detail} that Tracktion project conversion does not support yet.`);
}
