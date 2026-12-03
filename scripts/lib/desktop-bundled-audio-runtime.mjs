/* SPDX-License-Identifier: AGPL-3.0-only */

import { stageDesktopBundledAc3Runtime } from './desktop-bundled-ac3-runtime.mjs';
import { stageDesktopBundledAmrRuntime } from './desktop-bundled-amr-runtime.mjs';
import { stageDesktopBundledFlacRuntime } from './desktop-bundled-flac-runtime.mjs';
import { stageDesktopBundledLameRuntime } from './desktop-bundled-lame-runtime.mjs';
import { stageDesktopBundledMpg123Runtime } from './desktop-bundled-mpg123-runtime.mjs';
import { stageDesktopBundledOpusRuntime } from './desktop-bundled-opus-runtime.mjs';
import { stageDesktopBundledTwolameRuntime } from './desktop-bundled-twolame-runtime.mjs';
import { stageDesktopBundledVorbisRuntime } from './desktop-bundled-vorbis-runtime.mjs';
import { stageDesktopBundledWmaRuntime } from './desktop-bundled-wma-runtime.mjs';
import { stageDesktopBundledWavPackRuntime } from './desktop-bundled-wavpack-runtime.mjs';

/** Stages every exact reviewed bundled audio payload into the compiled graph. */
export async function stageDesktopBundledAudioRuntime(options) {
	await stageDesktopBundledAc3Runtime(options);
	await stageDesktopBundledAmrRuntime(options);
	await stageDesktopBundledFlacRuntime(options);
	await stageDesktopBundledLameRuntime(options);
	await stageDesktopBundledMpg123Runtime(options);
	await stageDesktopBundledOpusRuntime(options);
	await stageDesktopBundledTwolameRuntime(options);
	await stageDesktopBundledVorbisRuntime(options);
	await stageDesktopBundledWavPackRuntime(options);
	await stageDesktopBundledWmaRuntime(options);
}
