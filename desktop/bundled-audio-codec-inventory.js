/* SPDX-License-Identifier: AGPL-3.0-only */
// @ts-check

/** Paths are relative to the compiled runtime root in each product package. */
export const COMMON_CODEC_CONTROL_DEPENDENCIES = Object.freeze([
	'desktop/bundled-audio-codec-identity.js',
	'desktop/bundled-audio-codec-helper-configuration.js',
	'desktop/bundled-audio-codec-inventory.js',
	'desktop/desktop-audio-codec-capability-contract.js',
	'desktop/desktop-audio-codec-operation-contract.js',
	'desktop/desktop-audio-decode-formats.js',
	'src/common/editor/desktop-codec-provider-catalog.js',
	'desktop/audio-codec-stream-helper.js',
	'desktop/bundled-ac3-wasm.js',
	'desktop/direct-bundled-audio-codec-wasm.js',
	'desktop/finite-float32-pcm.js',
	'src/common/editor/ac3/ac3-syncframes.js',
	'src/common/editor/amr/amr-codec.js',
	'src/common/editor/amr/amr-profile.js',
	'src/common/editor/amr/amr-storage.js',
	'desktop/bundled-amr-wasm.js',
	'desktop/desktop-audio-codec-encode-rates.js',
	'desktop/desktop-audio-stream-contract.js',
	'desktop/bundled-flac-stream.js',
	'desktop/bundled-mpeg-audio-stream.js',
	'src/common/editor/ogg-page-crc.js',
	'desktop/bundled-opus-stream.js',
	'desktop/bundled-vorbis-stream.js',
	'desktop/bundled-wavpack-stream.js',
	'src/common/editor/browser-dedicated-audio-codec.js',
	'src/common/editor/browser-dedicated-audio-profiles.js',
	'src/common/editor/browser-dedicated-audio-output-validation.js',
	'src/common/editor/dedicated-audio-encode-session.js',
	'src/common/editor/asf-header.js',
	'src/common/editor/wma/wma-asf.js',
	'src/common/editor/wma/wma-browser-payload.js',
	'src/common/editor/wma/wma-codec.js',
	'src/common/editor/wma/wma-export-profile.js',
	'src/common/editor/aac-export-profile.js',
	'src/common/editor/wma/wma-output-validation.js',
	'src/common/editor/wma/wma-payload-evidence.js',
	'src/common/editor/wma/wma-pcm-layout.js',
	'desktop/desktop-wma-stream-decode.js',
	'src/common/editor/large-audio-policy.js',
	'src/common/editor/wavpack-float32-chunk-layout.js',
]);

const COMMON_EXECUTION_DEPENDENCIES = Object.freeze([...COMMON_CODEC_CONTROL_DEPENDENCIES,
	'desktop/authenticated-bundled-audio-codec-runtime-loader.js',
	'desktop/bundled-audio-codec-runtime-support.js',
].sort());
const PROVIDER_CATALOG = ['desktop/bundled-audio-codec-provider-catalog.js'];
const WAVPACK_RUNTIME = ['src/common/editor/desktop-wavpack-codec-profile.js',
	'src/common/editor/wavpack/pcm.js', 'src/common/editor/wavpack/runtime.js'];

export const BUNDLED_AUDIO_CODEC_FILES = Object.freeze({
	ac3: codecFiles('ac3', 'loadBundledAc3AudioCodecRuntime', 573_184,
		'0d6ec8008c0b59a09fa75226562713e707950ec60cda16bf78055ec0d5b8adb1', PROVIDER_CATALOG),
	amr: codecFiles('amr', 'loadBundledAmrAudioCodecRuntime', 368_992,
		'fddd1182ebd5c6eb21fc453d6bca44f189dec9979c340d0b92c8e1a4f76b2a78', PROVIDER_CATALOG),
	flac: codecFiles('flac', 'loadBundledFlacAudioCodecRuntime', 154763,
		'6246c5d6979f25b733e399383004a6a861478802c376d59885a7b2c7130a1584'),
	lame: codecFiles('lame', 'loadBundledLameAudioCodecRuntime', 214_198,
		'e8ca1786d95a56ead1fc2294be98ea68d31eed5837abd79d2a3322a0af946c6f'),
	mpg123: codecFiles('mpg123', 'loadBundledMpg123AudioCodecRuntime', 173_764,
		'1aa30e6e25a9503be94ce3720ce6c4af649b2412c191a6f800f36dd619270bc2'),
	opus: codecFiles('opus', 'loadBundledOpusAudioCodecRuntime', 388526,
		'cc5577fa2a6c74781b7eb57bd754f7d9b50b2355a83d85b0f0cfe96415607dce'),
	twolame: codecFiles('twolame', 'loadBundledTwolameAudioCodecRuntime', 148_312,
		'8b89b6a12eab302c92960865c6b1c7d33df86d6d8760c8549a8ee38a99ef2b30'),
	vorbis: codecFiles('vorbis', 'loadBundledVorbisAudioCodecRuntime', 526_926,
		'cfa42717394ce29f8af676fb0ad7bff632306f75e536211eb85b7cc5aaf09aa0'),
	wavpack: codecFiles('wavpack', 'loadBundledWavPackAudioCodecRuntime', 148_868,
		'5197fb8fd8e6cbef210acad11eb2a9dd8395a519b5fd64ba14a1b4978041b0c5', WAVPACK_RUNTIME),
	wma: codecFiles('wma', 'loadBundledWmaAudioCodecRuntime', 784_956,
		'130164aaff5da4bbc064d9795daee4b808b9c0cfe07896d3fd3e56a225181b1c', PROVIDER_CATALOG),
});

export const BUNDLED_AUDIO_CODEC_IDS = Object.freeze(
	/** @type {(keyof typeof BUNDLED_AUDIO_CODEC_FILES)[]} */ (Object.keys(BUNDLED_AUDIO_CODEC_FILES)),
);

/**
 * @param {string} codec
 * @param {string} loaderName
 * @param {number} wasmBytes
 * @param {string} wasmSha256
 * @param {readonly string[]} extra
 */
function codecFiles(codec, loaderName, wasmBytes, wasmSha256, extra = []) {
	return Object.freeze({
		moduleFile: `desktop/bundled-${codec}-audio-codec-runtime.js`,
		wasmFile: `src/common/editor/${codec}/${codec}.wasm`,
		loaderName, wasmBytes, wasmSha256,
		dependencies: extra.length ? Object.freeze([...COMMON_EXECUTION_DEPENDENCIES, ...extra].sort()) : COMMON_EXECUTION_DEPENDENCIES,
	});
}
