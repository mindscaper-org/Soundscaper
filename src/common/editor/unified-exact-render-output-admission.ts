/* SPDX-License-Identifier: AGPL-3.0-only */

import {
	VIDEO_KEYFRAME_ENCODER_MAXIMUM_AUDIO_FRAME_RATE,
	VIDEO_KEYFRAME_ENCODER_MAXIMUM_FRAME_BYTES,
	VIDEO_KEYFRAME_ENCODER_MAXIMUM_FRAME_COUNT,
	VIDEO_KEYFRAME_ENCODER_MAXIMUM_HEIGHT,
	VIDEO_KEYFRAME_ENCODER_MAXIMUM_TOTAL_RGBA_BYTES,
	VIDEO_KEYFRAME_ENCODER_MAXIMUM_WIDTH,
} from './video-keyframe-encoder-admission.ts';
import { NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_RATE_TERM } from './native-media-image-sequence.ts';
import { nativeRgbaFramePackV1ByteLength } from './native-rgba-frame-pack-v1-contract.ts';
import {
	nativeMediaV14EncodeDispatch,
	type NativeMediaV14EncodeProfileId,
} from './native-media-v14-native-dispatch.ts';

import { nativeLegacyVideoFormatForProfile } from './native-legacy-video-formats.ts';
import type { UnifiedExactRenderFormat } from './unified-exact-render-plan-format.ts';
import { assertWmvGeometry } from './wmv/wmv-profile.ts';
import { assertLegacyVideoDeliveryGeometry, LEGACY_VIDEO_DELIVERIES, LEGACY_VIDEO_MAXIMUM_FRAME_RATE } from './wmv/legacy-video-delivery.ts';
import { assertBundledVideoFrameCount } from './wmv/bundled-video-delivery.ts';

interface UnifiedOutputAdmission {
	readonly version: 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16;
	readonly deliveryProfile?: NativeMediaV14EncodeProfileId;
	readonly format: Pick<UnifiedExactRenderFormat, 'container'>;
	readonly codecs: Readonly<{
		readonly video: string;
		readonly videoEncoder: string;
		readonly audio: string | null;
		readonly audioEncoder: string | null;
		readonly pixelFormat: string;
	}>;
	readonly output: Readonly<{
		readonly frameRate: Readonly<{ readonly num: number; readonly den: number }>;
		readonly frameCount: number;
		readonly canvas: Readonly<{ readonly width: number; readonly height: number; readonly pixelFormat: string }>;
		readonly includeAudio: boolean;
		readonly audioLayout?: string | null;
	}>;
}

const LEGACY_TUPLES = Object.freeze({
	cineform: Object.freeze({ container: 'mov', video: 'cfhd', videoEncoder: 'cfhd', pixelFormat: 'yuv422p10le', audioEncoder: null, imageSequence: false }),
	mp4: Object.freeze({ container: 'mp4', video: 'h264', videoEncoder: 'libx264', pixelFormat: 'yuv420p', audioEncoder: null, imageSequence: false }),
	webm: Object.freeze({ container: 'webm', video: 'vp9', videoEncoder: 'libvpx-vp9', pixelFormat: 'yuv420p', audioEncoder: null, imageSequence: false }),
});

const WMV_TUPLES = Object.freeze({
	wmv1: Object.freeze({ container: 'asf', video: 'wmv1', videoEncoder: 'wmv1', pixelFormat: 'yuv420p', audioEncoder: 'wmav2', imageSequence: false }),
	wmv2: Object.freeze({ container: 'asf', video: 'wmv2', videoEncoder: 'wmv2', pixelFormat: 'yuv420p', audioEncoder: 'wmav2', imageSequence: false }),
});

/** Close every generation over one reproducible delivery tuple and work domain. */
export function assertUnifiedExactRenderOutputAdmission(value: UnifiedOutputAdmission): void {
	const descriptor = value.version === 14 || value.version === 15
		? professionalDescriptor(value.deliveryProfile)
		: legacyDescriptor(value);
	if (!descriptor || descriptor.container !== value.format.container) {
		throw new RangeError(`Unified V${String(value.version)} container ${value.format.container} is unavailable.`);
	}
	const codecs = value.codecs;
	const audioMatches = value.output.includeAudio
		? descriptor.audioEncoder !== null
			&& codecs.audio === descriptor.audioEncoder && codecs.audioEncoder === descriptor.audioEncoder
		: codecs.audio === null && codecs.audioEncoder === null;
	if (codecs.video !== descriptor.video || codecs.videoEncoder !== descriptor.videoEncoder
		|| !audioMatches || codecs.pixelFormat !== descriptor.pixelFormat
		|| value.output.canvas.pixelFormat !== descriptor.pixelFormat) {
		throw new RangeError(`Unified V${String(value.version)} codec tuple does not match its exact ${value.format.container} format.`);
	}
	if (value.output.includeAudio && descriptor.audioEncoder === 'mp2'
		&& value.output.audioLayout !== 'mono' && value.output.audioLayout !== 'stereo') {
		throw new RangeError('MPEG Layer II delivery requires a mono or stereo mix.');
	}
	const { width, height } = value.output.canvas;
	if (descriptor.container === 'asf') assertWmvGeometry({ width, height, frameRate: value.output.frameRate });
	const bundledLegacy = value.version === 13 && legacyBundledDescriptor(value);
	if (bundledLegacy) assertLegacyVideoDeliveryGeometry(bundledLegacy.id, { width, height, frameRate: value.output.frameRate });
	if (bundledLegacy || descriptor.container === 'asf') assertBundledVideoFrameCount(value.output.frameCount, value.output.frameRate);
	if (width % 2 !== 0 || height % 2 !== 0
		|| width > VIDEO_KEYFRAME_ENCODER_MAXIMUM_WIDTH
		|| height > VIDEO_KEYFRAME_ENCODER_MAXIMUM_HEIGHT) {
		throw new RangeError('Unified render canvas escapes its exact even encoder geometry.');
	}
	const frameBytes = BigInt(width) * BigInt(height) * 4n;
	if (frameBytes > BigInt(VIDEO_KEYFRAME_ENCODER_MAXIMUM_FRAME_BYTES)) {
		throw new RangeError('Unified render canvas exceeds the bounded RGBA frame work domain.');
	}
	const workExceedsBound = value.version === 14 || value.version === 15
		? (() => {
			try {
				nativeRgbaFramePackV1ByteLength({ width, height, frameCount: value.output.frameCount });
				return false;
			} catch { return true; }
		})()
		: frameBytes * BigInt(value.output.frameCount)
			> BigInt(VIDEO_KEYFRAME_ENCODER_MAXIMUM_TOTAL_RGBA_BYTES);
	if (value.output.frameCount > VIDEO_KEYFRAME_ENCODER_MAXIMUM_FRAME_COUNT || workExceedsBound) {
		throw new RangeError('Unified render output exceeds the bounded encoder work domain.');
	}
	const rate = value.output.frameRate;
	const maximumRate = bundledLegacy ? LEGACY_VIDEO_MAXIMUM_FRAME_RATE : VIDEO_KEYFRAME_ENCODER_MAXIMUM_AUDIO_FRAME_RATE;
	const fixed = nativeLegacyVideoFormatForProfile(value.deliveryProfile)?.geometry;
	if (fixed && (width !== fixed.width || height !== fixed.height
		|| rate.num !== fixed.frameRate.num || rate.den !== fixed.frameRate.den)) {
		throw new RangeError('The selected legacy video profile requires its fixed output geometry and cadence.');
	}
	const rateInvalid = descriptor.imageSequence === true
		? rate.num > NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_RATE_TERM
			|| rate.den > NATIVE_MEDIA_IMAGE_SEQUENCE_MAXIMUM_RATE_TERM
		: BigInt(rate.num) < BigInt(rate.den)
			|| BigInt(rate.num) > BigInt(maximumRate) * BigInt(rate.den);
	if (rateInvalid) {
		throw new RangeError(descriptor.imageSequence === true
			? 'Unified image-sequence output rate escapes its exact rational-term domain.'
			: `Unified render output rate escapes its exact 1 through ${maximumRate} fps domain.`);
	}
}

function legacyDescriptor(value: UnifiedOutputAdmission) {
	const { container } = value.format;
	const bundled = value.version === 13 && legacyBundledDescriptor(value);
	if (bundled) return { ...bundled, video: bundled.videoCodec, imageSequence: false };
	if (container === 'mp4' || container === 'webm') return LEGACY_TUPLES[container];
	const { video } = value.codecs;
	if (value.version === 13 && container === 'mov') return LEGACY_TUPLES.cineform;
	if (value.version === 13 && container === 'asf' && (video === 'wmv1' || video === 'wmv2')) return WMV_TUPLES[video];
	return null;
}

function legacyBundledDescriptor(value: UnifiedOutputAdmission) {
	return Object.values(LEGACY_VIDEO_DELIVERIES)
		.find(row => row.container === value.format.container && row.videoCodec === value.codecs.video);
}

function professionalDescriptor(profileId: NativeMediaV14EncodeProfileId | undefined) {
	if (profileId === undefined) return null;
	const row = nativeMediaV14EncodeDispatch(profileId);
	return Object.freeze({
		container: row.muxer,
		video: nativeLegacyVideoFormatForProfile(profileId)?.videoCodec ?? (profileId.startsWith('encode-hevc-') ? 'hevc'
				: profileId === 'encode-webm-vp8' ? 'vp8'
					: profileId.startsWith('encode-webm-vp9') ? 'vp9'
						: profileId === 'encode-webm-av1' ? 'av1'
					: profileId.startsWith('encode-mov-prores-') ? 'prores'
						: profileId === 'encode-mxf-dnxhr-hqx' ? 'dnxhr'
							: profileId === 'encode-matroska-ffv1' ? 'ffv1'
								: row.encoder),
		videoEncoder: row.encoder, pixelFormat: row.pixelFormat, audioEncoder: row.audioEncoder,
		imageSequence: row.imageSequence,
	});
}
