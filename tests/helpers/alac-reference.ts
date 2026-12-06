/* SPDX-License-Identifier: AGPL-3.0-only */
import { decodeMatroskaFixtureWithFfmpeg } from './matroska-audio-import-fixture.ts';

export async function referenceAlacPcm16(input: Uint8Array): Promise<Uint8Array> {
	return decodeMatroskaFixtureWithFfmpeg(input, {
		inputName: 'alac-fixture.m4a', outputName: 'alac-fixture.pcm',
		arguments: ['-hide_banner', '-y', '-i', 'alac-fixture.m4a', '-c:a', 'pcm_s16le', '-f', 's16le', 'alac-fixture.pcm'],
	});
}
