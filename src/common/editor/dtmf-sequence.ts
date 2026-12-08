/* SPDX-License-Identifier: AGPL-3.0-only */

export function inspectDtmfSequence(value: unknown): Readonly<{
	sequence: string;
	error: 'generatorDtmfEmpty' | 'generatorDtmfSymbol' | null;
}> {
	const sequence = String(value ?? '').replace(/[a-d]/g, key => key.toUpperCase()).replace(/[\s,-]+/g, '');
	return { sequence, error: !sequence ? 'generatorDtmfEmpty' : /[^0-9A-D*#]/u.test(sequence) ? 'generatorDtmfSymbol' : null };
}

/** Unscaled and duration-adjusted tones must contain at least one sample. */
export function dtmfToneFitsSample(toneSeconds: number, sampleRate: number, durationScale = 1): boolean {
	// A quotient such as (15 / 44100) / 15 can underflow by one ULP.
	return toneSeconds * sampleRate * durationScale >= 1 - 4 * Number.EPSILON;
}
