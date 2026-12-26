/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER } from '../src/common/editor/desktop-main-audio-codec-runtime-marker.ts';
import { createVideoKeyframeExportPlanV7 } from '../src/common/editor/video-keyframe-export-plan-v7.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { encodeBundledVideoDelivery } from '../src/soundscaper/bundled-video-delivery.ts';

for (const phase of ['before mix inspection', 'while reading the mix header', 'during native audio preparation'] as const) {
	void test(`bundled video skips retired delivery work ${phase}`, async context => {
		const plan = createVideoKeyframeExportPlanV7({
			format: 'mp4', includeAudio: true, bundledAudioCodec: 'ac3', sampleRate: 48_000,
			range: { startFrame: 0, endFrame: 1_600, durationFrames: 1_600 },
			canvas: { width: 64, height: 32, frameRate: { num: 30, den: 1 }, fit: 'contain', pixelFormat: 'yuv420p',
				backgroundColor: '#000000', referenceClipId: 'clip', referenceSourceId: 'camera' },
			activeClipIds: ['clip'], activeSourceIds: ['camera'],
			sources: [{ kind: 'video', id: 'camera', storageKey: 'camera', mimeType: 'video/mp4', contentSha256: '12'.repeat(32) }],
		});
		const audioMix = new Blob([Uint8Array.from(encodeWav([new Float32Array(1_600)], { sampleRate: 48_000 }))]);
		const retirement = new AbortController();
		const reason = new DOMException('The video delivery was retired.', 'AbortError');
		let stale = phase === 'before mix inspection';
		const slice = audioMix.slice.bind(audioMix);
		const mixReads = context.mock.method(audioMix, 'slice', (...bounds: Parameters<Blob['slice']>) => {
			if (phase === 'while reading the mix header') stale = true;
			return slice(...bounds);
		});
		const preparePcmStream = context.mock.fn(async () => {
			if (phase === 'during native audio preparation') retirement.abort(reason);
			return { encode() { assert.fail('The retired delivery started native audio encoding.'); } };
		});
		const encodePicture = context.mock.fn(async () => assert.fail('The retired delivery started picture encoding.'));
		try {
			await assert.rejects(encodeBundledVideoDelivery({
				canonicalProject: {}, exportProject: {}, plan, timingBySourceId: new Map(), videoBlobs: new Map(), audioMix,
				webCodecs: null, maximumOutputBytes: 64_000, signal: retirement.signal, assertCurrent() { if (stale) throw reason; },
				editorFfmpeg: { [DESKTOP_MAIN_AUDIO_CODEC_RUNTIME_MARKER]: true, preparePcmStream },
			}, plan, encodePicture), error => error === reason);
		} finally { mixReads.mock.restore(); }
		if (phase === 'before mix inspection') assert.equal(mixReads.mock.callCount(), 0);
		else assert.ok(mixReads.mock.callCount() > 0);
		assert.equal(preparePcmStream.mock.callCount(), phase === 'during native audio preparation' ? 1 : 0);
		assert.equal(encodePicture.mock.callCount(), 0);
	});
}
