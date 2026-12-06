/* SPDX-License-Identifier: AGPL-3.0-only */

import type { StreamedAudioImportStreamOptions } from './browser-streamed-audio-import.ts';

export interface SndfilePcmImport {
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly frameCount: number;
	readonly mimeType: string;
	stream(options: StreamedAudioImportStreamOptions): Promise<void>;
	dispose(): Promise<void>;
}

const PCM_CONTAINER_MIME_TYPES: Readonly<Record<string, string>> = {
	'.snd': 'audio/basic', 'dns.': 'audio/basic', 'fap ': 'audio/x-paris', ' paf': 'audio/x-paris',
	NIST: 'audio/x-nist', Crea: 'audio/x-voc', riff: 'audio/x-wave64', caff: 'audio/x-caf',
	MATL: 'application/x-matlab-data', PVF1: 'audio/x-pvf', '2BIT': 'audio/x-avr',
	Diam: 'audio/x-dwd', LM89: 'audio/x-txw', '53\0\0': 'audio/x-txw',
};

// Identify libsndfile containers before loading the decoder or reading frames.
export function sndfilePcmContainerMimeType(bytes: Uint8Array, byteLength: number): string | null {
	if (bytes.byteLength !== 12) return null;
	const magic = String.fromCharCode(...bytes.subarray(0, 4));
	const form = String.fromCharCode(...bytes.subarray(8, 12));
	if (magic === 'FORM') {
		if (form === 'AIFF' || form === 'AIFC') return 'audio/aiff';
		if (form === '8SVX' || form === '16SV') return 'audio/x-svx';
	}
	if (magic === 'Exte' && form === ' Ins') return 'audio/x-xi';
	if (magic === 'ALaw' && form === 'dFil') return 'audio/x-wve';
	if (form === 'WAVE' && ['RIFF', 'RIFX', 'RF64'].includes(magic)) return 'audio/wav';
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const big = view.getUint32(0);
	const little = view.getUint32(0, true);
	if ((big & 0xfffff8ff) === 0x64a30000 || (little & 0xfffff8ff) === 0x64a30000) return 'audio/x-ircam';
	if (view.getUint32(8) === 0x00020000 && big * 2 + 12 === byteLength) return 'audio/x-htk';
	if ((view.getUint32(4) === 1 && view.getUint32(8) === 1 && big === 1000)
		|| (view.getUint32(4, true) === 1 && view.getUint32(8, true) === 1 && little === 0)) return 'application/x-matlab-data';
	if (((big & 0xffff80ff) >>> 0) === 0xf07e0001) return 'audio/x-midi-sample-dump';
	if (big >>> 16 === 0x0104) return 'audio/x-mpc2k';
	return Object.hasOwn(PCM_CONTAINER_MIME_TYPES, magic) ? PCM_CONTAINER_MIME_TYPES[magic]! : null;
}
