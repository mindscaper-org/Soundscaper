/* SPDX-License-Identifier: AGPL-3.0-only */

import { NOISE_GATE_EFFECT_DEFINITION, normalizeNoiseGateParams } from '../common/editor/first-party-effects/standard/noise-gate-definition.ts';
import { readClosedDomainRecord } from '../common/foundation/closed-domain-value.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';

const ranges = {
	'noise-gate': { ...NOISE_GATE_EFFECT_DEFINITION.ranges, stereoLink: [0, 1] },
	'audacity-bass-treble': { bassDb: [-30, 30], trebleDb: [-30, 30], volumeDb: [-30, 30] },
} as const;

export type TracktionRackSettingsType = keyof typeof ranges;
export type TracktionRackSettingsCommand = Readonly<{
	kind: 'setRackEffectSettings';
	rackId: string;
	effectType: TracktionRackSettingsType;
	settings: Readonly<Record<string, number>>;
}>;

export function isTracktionRackSettingsType(type: unknown): type is TracktionRackSettingsType {
	return type === 'noise-gate' || type === 'audacity-bass-treble';
}

export function tracktionRackEffectId(scope: string, target: unknown, effect: string): string {
	const kind = scope === 'group' || scope === 'send' ? 'mixer-node' : scope;
	return tracktionAutomationToken(JSON.stringify([kind, kind === 'master' ? null : String(target), effect]));
}

export function readTracktionRackSettings(type: TracktionRackSettingsType, value: unknown): Readonly<Record<string, number>> {
	const limits = ranges[type];
	const settings = readClosedDomainRecord(value, 'Tracktion rack effect settings', Object.keys(limits));
	return Object.fromEntries(Object.entries(limits).map(([field, [minimum, maximum]]) => {
		const number = settings[field];
		if (typeof number !== 'number' || !Number.isFinite(number) || number < minimum || number > maximum
			|| (field === 'stereoLink' && !Number.isInteger(number))) {
			throw new RangeError(`Invalid Tracktion rack effect parameter ${field}.`);
		}
		return [field, number];
	}));
}

export function tracktionRackSettings(type: TracktionRackSettingsType, input: Readonly<Record<string, unknown>>) {
	if (type === 'noise-gate') {
		const { stereoLink, ...numeric } = normalizeNoiseGateParams(input);
		return readTracktionRackSettings(type, { ...numeric, stereoLink: stereoLink === 'linked' ? 1 : 0 });
	}
	return readTracktionRackSettings(type, Object.fromEntries(Object.keys(ranges[type]).map(field => [field, Number(input[field] ?? 0)])));
}

export function validateTracktionRackSettingsRequest(request: Readonly<Record<string, unknown>>): void {
	if (typeof request.rackId !== 'string' || !/^[a-f0-9]{64}$/u.test(request.rackId) || !isTracktionRackSettingsType(request.effectType)) {
		throw new TypeError('Invalid Tracktion rack effect settings handle.');
	}
	readTracktionRackSettings(request.effectType, request.settings);
}
