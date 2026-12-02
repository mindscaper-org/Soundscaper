/* SPDX-License-Identifier: AGPL-3.0-only */

import { inspectMatroskaAudioTracks, primaryMatroskaAudioTrack } from '../src/common/editor/matroska-audio-tracks.ts';

const DECODERS: ReadonlyMap<string, readonly string[]> = new Map([
	['A_AAC', ['aac', 'aac_fixed']], ['A_AC3', ['ac3', 'ac3_fixed']],
	['A_EAC3', ['eac3']], ['A_ALAC', ['alac']], ['A_DTS', ['dca']], ['A_FLAC', ['flac']],
	['A_MPEG/L1', ['mp1float', 'mp1']], ['A_MPEG/L2', ['mp2float', 'mp2']],
	['A_MPEG/L3', ['mp3float', 'mp3']], ['A_OPUS', ['opus']], ['A_TRUEHD', ['truehd']],
	['A_VORBIS', ['vorbis']], ['A_WAVPACK4', ['wavpack']],
]);
const PCM_DEPTHS = new Map([
	['A_PCM/INT/LIT', new Map([[8, 'pcm_u8'], [16, 'pcm_s16le'], [24, 'pcm_s24le'], [32, 'pcm_s32le']])],
	['A_PCM/INT/BIG', new Map([[8, 'pcm_u8'], [16, 'pcm_s16be'], [24, 'pcm_s24be'], [32, 'pcm_s32be']])],
	['A_PCM/FLOAT/IEEE', new Map([[32, 'pcm_f32le'], [64, 'pcm_f64le']])],
]);
const QUERY_DECODERS = Object.freeze([...new Set([
	...[...DECODERS.values()].flat(),
	...[...PCM_DEPTHS.values()].flatMap(depths => [...depths.values()]),
])]);

export function desktopMatroskaAudioProfile(bytes: Uint8Array) {
	const tracks = inspectMatroskaAudioTracks(bytes);
	const track = tracks && primaryMatroskaAudioTrack(tracks);
	if (!track) return null;
	const codecId = track.codecId.startsWith('A_AAC/') ? 'A_AAC'
		: track.codecId.startsWith('A_DTS/') ? 'A_DTS' : track.codecId;
	const pcmDecoder = track.bitDepth === null ? undefined : PCM_DEPTHS.get(codecId)?.get(track.bitDepth);
	const decoders = DECODERS.get(codecId) ?? (pcmDecoder ? [pcmDecoder] : []);
	return decoders.length ? Object.freeze({ stream: track.index, decoders }) : null;
}

export function desktopMatroskaAudioCapabilityDecoders(bytes: Uint8Array): readonly string[] {
	// The format-only capability query has no selected media. Execution requires
	// a real track table and resolves a codec-specific capability from it.
	return bytes.length === 1 && bytes[0] === 0 ? QUERY_DECODERS : desktopMatroskaAudioProfile(bytes)?.decoders ?? [];
}
