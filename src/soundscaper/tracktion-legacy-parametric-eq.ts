/* SPDX-License-Identifier: AGPL-3.0-only */

import { UnsupportedTracktionProjection } from './tracktion-legacy-admission.ts';
import { element } from './tracktion-legacy-edit-xml.ts';
import { tracktionParametricEqId, tracktionParametricEqSettings } from './tracktion-parametric-eq-contract.ts';

export function legacyTracktionParametricEq(values: Readonly<Record<string, unknown>>, id: number, channelCount: number,
	owner: Readonly<{ kind: string; id?: string }>, effectId: string,
	mapping?: Readonly<Record<string, string>>): string {
	try {
		const settings = tracktionParametricEqSettings(values, effectId);
		const bands = settings.bands.map(band => element('PEQBAND', { ...band })).join('');
		return element('PLUGIN', {
			type: 'soundscaperParametricEq', id, enabled: true, soundscaperPreserveChannels: true, ...mapping,
			soundscaperEqId: tracktionParametricEqId(owner.kind, owner.id, effectId),
			soundscaperEqChannels: channelCount, soundscaperResetOnPlayheadJump: true, outputGain: settings.outputGain,
		}, bands || undefined);
	} catch (error) {
		if (error instanceof RangeError || error instanceof TypeError) throw new UnsupportedTracktionProjection(error.message);
		throw error;
	}
}
