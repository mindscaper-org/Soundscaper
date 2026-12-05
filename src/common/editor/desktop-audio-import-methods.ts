/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DesktopAudioCodecCapabilityQuery } from '../../../desktop/desktop-audio-codec-capability-contract.ts';
import { queryDesktopAudioCodecCapability } from './desktop-audio-codec-capabilities.ts';
import type { DesktopAudioStreamCommandBridge } from './desktop-audio-stream-encoder.ts';

export function createDesktopAudioImportMethods(options: Readonly<{
	stream: DesktopAudioStreamCommandBridge;
	capabilities(query: DesktopAudioCodecCapabilityQuery): unknown | Promise<unknown>;
	assertActive(): void;
	trackCancellation(cancel: (reason: unknown) => void): () => void;
}>) {
	const { stream, capabilities, assertActive, trackCancellation } = options;
	return {
		async openSndfileImport(file: Blob, signal?: AbortSignal) {
			assertActive();
			const { openDesktopSndfileImport } = await import('./desktop-sndfile-import.ts');
			const { session, release } = await ownImport(signal, async operationSignal => {
				const native = await openDesktopSndfileImport(file, stream, operationSignal);
				if (native) return native;
				const { openFileSndfileImport } = await import('./sndfile/open-file-sndfile-import.ts');
				return await openFileSndfileImport(file, operationSignal, true);
			});
			return session && Object.freeze({ ...session, async dispose() { release(); await session.dispose(); } });
		},
		async openWmaImport(file: Blob, signal?: AbortSignal) {
			assertActive();
			const { openDesktopWmaImport } = await import('./wma/wma-desktop-import.ts');
			const { session, release } = await ownImport(signal, operationSignal => openDesktopWmaImport(file, stream, async () => {
				const capability = await queryDesktopAudioCodecCapability(capabilities, {
					operation: 'audio-decode', format: 'wma', sampleRate: 48_000, channelCount: 2,
					settings: { sampleFormat: 'f32le' },
				});
				assertActive();
				return capability.available && capability.provider === 'bundled';
			}, operationSignal));
			return Object.freeze({ ...session, dispose() { release(); session.dispose(); } });
		},
	};

	async function ownImport<Session>(signal: AbortSignal | undefined, open: (signal: AbortSignal) => Promise<Session>) {
		assertActive();
		const controller = new AbortController();
		const release = trackCancellation(reason => controller.abort(reason));
		try {
			const session = await open(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
			if (session === null) release();
			return { session, release };
		} catch (error) { release(); throw error; }
	}
}
