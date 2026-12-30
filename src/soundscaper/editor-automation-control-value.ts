/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ParameterDescriptor } from '../common/editor/parameter-address.ts';
import { isSafeIntegerInRange } from '../common/foundation/safe-integer-range.ts';
import { isFiniteNumber } from '../common/foundation/scalar-admission.ts';

export function normalizeControlValue(value: unknown, descriptor: ParameterDescriptor): number {
	if (!isFiniteNumber(value)) {
		throw new RangeError('Automation control value must be a finite canonical number.');
	}
	if (value < descriptor.minimum || value > descriptor.maximum) {
		throw new RangeError('Automation control value is outside its parameter range.');
	}
	// Bipolar knobs can round a negative fraction to zero during a drag.
	return value === 0 ? 0 : value;
}

export function nonNegativeFrame(value: unknown): number {
	if (!isSafeIntegerInRange(value, 0)) {
		throw new RangeError('Automation frame authority must be a non-negative safe integer.');
	}
	return Number(value);
}

export function positiveSafeInteger(value: unknown, name: string): number {
	if (!isSafeIntegerInRange(value, 1)) {
		throw new RangeError(`${name} must be a positive safe integer.`);
	}
	return Number(value);
}

export function safeIncrement(value: number, name: string): number {
	const next = value + 1;
	if (!Number.isSafeInteger(next)) throw new RangeError(`${name} overflowed.`);
	return next;
}
