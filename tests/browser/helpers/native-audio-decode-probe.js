/* SPDX-License-Identifier: AGPL-3.0-only */

export function probeNativeAudio(page, bytes, { sampleRate, channelCount, readSamples = false }) {
	return page.evaluate(async ({ bytes, sampleRate, channelCount, readSamples }) => {
		const stalled = Symbol('stalled decode');
		const decode = async () => {
			let timer;
			try {
				const offline = new OfflineAudioContext(channelCount, 1, sampleRate);
				const buffer = await Promise.race([
					offline.decodeAudioData(Uint8Array.from(bytes).buffer),
					new Promise(resolve => { timer = setTimeout(() => resolve(stalled), 10_000); }),
				]);
				if (buffer === stalled) return stalled;
				return {
					frameCount: buffer.length,
					channelCount: buffer.numberOfChannels,
					samples: readSamples ? Array.from({ length: buffer.numberOfChannels },
						(_, channel) => [...buffer.getChannelData(channel)]) : [],
				};
			} catch { return null; }
			finally { clearTimeout(timer); }
		};
		const result = await decode();
		if (result !== stalled) return result;
		// WebKit gives each audio context its own native decode thread.
		const retry = await decode();
		if (retry === stalled) throw new Error('Both native audio decode probes stalled.');
		return retry;
	}, { bytes: [...bytes], sampleRate, channelCount, readSamples });
}
