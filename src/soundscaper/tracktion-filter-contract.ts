/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ParameterAddress, StripRef } from '../common/editor/parameter-address.ts';
import { tracktionAutomationToken } from './tracktion-automation-contract.ts';

export type FilterAddress = Extract<ParameterAddress, { kind: 'effect' }>;
export type TracktionFilterControl = 'frequency' | 'q';

export function isTracktionFilterControl(value: unknown): value is TracktionFilterControl {
	return value === 'frequency' || value === 'q';
}

export function isTracktionResonantFilter(type: unknown): type is 'lowpass' | 'highpass' {
	return type === 'lowpass' || type === 'highpass';
}

export function tracktionFilterToken(strip: StripRef, effectId: string): string {
	return tracktionAutomationToken(JSON.stringify([strip.kind, 'id' in strip ? strip.id : null, effectId]));
}
