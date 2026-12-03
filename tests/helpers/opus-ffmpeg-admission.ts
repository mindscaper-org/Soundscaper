/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ExternalFfmpegRuntimeAdmission } from '../../desktop/external-ffmpeg-preference-service.ts';
import { externalFfmpegExecutablePairClosureSha256 } from
	'../../desktop/external-ffmpeg-node-runtime.ts';

export function opusAdmission(
	executablePath: string,
	version = '9.0.1',
	generationCharacter = '4',
	ffmpegSha256 = '1'.repeat(64),
): ExternalFfmpegRuntimeAdmission {
	const ffprobeSha256 = '2'.repeat(64);
	const ffprobePath = executablePath.endsWith('.exe')
		? executablePath.replace(/ffmpeg\.exe$/iu, 'ffprobe.exe')
		: executablePath.replace(/ffmpeg$/u, 'ffprobe');
	return {
		executablePath, version, capabilityGeneration: generationCharacter.repeat(64),
		identity: {
			version, ffmpegSha256, ffprobeSha256, ffprobePath,
			executablePairClosureSha256: externalFfmpegExecutablePairClosureSha256({
				ffmpegPath: executablePath, ffmpegSha256, ffprobePath, ffprobeSha256,
			}),
		},
		capabilities: {
			encoders: ['libopus', 'pcm_f32le'], decoders: ['pcm_f32le', 'opus'],
			muxers: ['opus', 'wav'], demuxers: ['f32le', 'ogg'], filters: ['aresample'],
		},
	};
}
