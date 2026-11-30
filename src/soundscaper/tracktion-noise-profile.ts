/* SPDX-License-Identifier: AGPL-3.0-only */

/** A captured 2,048-point Hann spectrum stays on its original sample clock. */
export function tracktionNoiseProfileAttributes(context: unknown) {
	const value = context && typeof context === 'object' && 'noiseProfile' in context ? context.noiseProfile : null;
	const profile = value && typeof value === 'object' ? value as Readonly<Record<string, unknown>> : {};
	const { sampleRate, meanPowers } = profile;
	if (profile.type !== 'audacity-noise-profile' || profile.version !== 1 || profile.windowSize !== 2_048
		|| profile.stepsPerWindow !== 4 || (profile.windowType !== undefined && profile.windowType !== 'hann-hann')
		|| typeof sampleRate !== 'number' || !Number.isFinite(sampleRate) || sampleRate < 8_000 || sampleRate > 384_000
		|| !(Array.isArray(meanPowers) || meanPowers instanceof Float32Array) || meanPowers.length !== 1_025) {
		throw new RangeError('Noise Reduction requires a captured Audacity noise profile.');
	}
	const bytes = new Uint8Array(meanPowers.length * 4);
	const spectrum = new DataView(bytes.buffer);
	for (const [index, value] of meanPowers.entries()) {
		if (typeof value !== 'number' || !Number.isFinite(Math.fround(value)) || value < 0) {
			throw new RangeError('The Noise Reduction profile contains an invalid power spectrum.');
		}
		spectrum.setFloat32(index * 4, value, true);
	}
	return { soundscaperNoiseProfileRate: sampleRate, soundscaperNoiseProfile: btoa(String.fromCharCode(...bytes)) };
}
