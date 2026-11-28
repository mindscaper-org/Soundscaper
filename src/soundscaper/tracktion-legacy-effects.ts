/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function legacyTracktionEffects(effects: readonly Readonly<Record<string, unknown>>[], active: boolean, nextId: () => number,
	detectorFor: (effectId: unknown) => number | undefined): string[] {
	if (!active) return [];
	return effects.filter(({ enabled, bypassed }) => enabled !== false && bypassed !== true).map(({ id, type, params }) => {
		const values = params && typeof params === 'object' ? params as Readonly<Record<string, unknown>> : {};
		if (type === 'gate') return gate(values, nextId(), detectorFor(id));
		if (type === 'delay') return element('PLUGIN', {
			type: 'delay', id: nextId(), enabled: true,
			mix: bounded(values.mix, 0.25, 1),
			soundscaperDelaySeconds: bounded(values.time ?? values.delayTime, 0.25, 5),
			soundscaperDelayFeedback: bounded(values.feedback, 0.25, 0.95),
		});
		throw new UnsupportedTracktionProjection('This Soundscaper project uses plug-in or effect state that Tracktion project conversion does not support yet.');
	});
}

function gate(values: Readonly<Record<string, unknown>>, id: number, detector: number | undefined): string {
	const wires = detector === undefined ? undefined : element('SIDECHAINCONNECTIONS', {},
		[0, 1, 2, 3].map(channel => element('SIDECHAINCONNECTION', { srcChan: channel, dstChan: channel })).join('\n'));
	return element('PLUGIN', { type: 'soundscaperGate', id, enabled: true, ...(detector !== undefined && { sidechainSourceID: detector }),
		threshold: bounded(values.threshold, -50, 0, -100), rangeDb: bounded(values.rangeDb, -80, 0, -100),
		attack: bounded(values.attack, .005, 1), release: bounded(values.release, .1, 3, .01), hold: bounded(values.hold, .05, 2),
	}, wires);
}

function bounded(value: unknown, fallback: number, maximum: number, minimum = 0): number {
	const number = typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || value === null ? Number(value) : fallback;
	return Math.max(minimum, Math.min(maximum, Number.isFinite(number) ? number : fallback));
}
