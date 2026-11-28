/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { element } from './tracktion-legacy-edit-xml.ts';

export function legacyTracktionEffects(effects: readonly Readonly<Record<string, unknown>>[], active: boolean, nextId: () => number): string[] {
	if (!active) return [];
	return effects.filter(({ enabled }) => enabled !== false).map(({ type, params }) => {
		if (type !== 'delay') {
			throw new UnsupportedTracktionProjection('This Soundscaper project uses plug-in or effect state that Tracktion project conversion does not support yet.');
		}
		const values = params && typeof params === 'object' ? params as Readonly<Record<string, unknown>> : {};
		return element('PLUGIN', {
			type: 'delay', id: nextId(), enabled: true,
			mix: bounded(values.mix, 0.25, 1),
			soundscaperDelaySeconds: bounded(values.time ?? values.delayTime, 0.25, 5),
			soundscaperDelayFeedback: bounded(values.feedback, 0.25, 0.95),
		});
	});
}

function bounded(value: unknown, fallback: number, maximum: number): number {
	const number = typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' || value === null ? Number(value) : fallback;
	return Math.max(0, Math.min(maximum, Number.isFinite(number) ? number : fallback));
}
