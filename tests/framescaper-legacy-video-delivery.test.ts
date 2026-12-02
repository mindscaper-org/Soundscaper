/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { nativeMediaV14EncodeDispatch } from '../src/common/editor/native-media-v14-native-dispatch.ts';
import { normalizeUnifiedExactRenderFormat } from '../src/common/editor/unified-exact-render-plan-format.ts';
import {
	framescaperNativeMediaNativeDeliveryProfile,
	snapshotFramescaperNativeRenderDeliveryRequestNativeMedia,
} from '../src/framescaper/editor-native-project-action-requests.ts';

test('closed legacy delivery choices have an exact native muxer and audio policy', () => {
	for (const [format, container, extension, mimeType, encoder, audio] of [
		['h261', 'h261', 'h261', 'video/h261', 'h261', null],
		['h263', 'h263', 'h263', 'video/h263', 'h263', null],
		['h264', 'h264', 'h264', 'video/h264', 'libx264', null],
		['h264-mp4', 'mp4', 'mp4', 'video/mp4', 'libx264', 'aac'],
		['mpeg2-video', 'mpeg2video', 'm2v', 'video/mpeg', 'mpeg2video', null],
		['mpeg2-program', 'vob', 'mpg', 'video/mpeg', 'mpeg2video', 'mp2'],
		['mpeg2-transport', 'mpegts', 'ts', 'video/mp2t', 'mpeg2video', 'mp2'],
	] as const) {
		const delivery = snapshotFramescaperNativeRenderDeliveryRequestNativeMedia({ kind: 'encoded-legacy-video', format });
		const row = nativeMediaV14EncodeDispatch(framescaperNativeMediaNativeDeliveryProfile(delivery));
		assert.deepEqual(normalizeUnifiedExactRenderFormat({ container, extension, mimeType }, 14),
			{ container, extension, mimeType });
		assert.deepEqual([row.muxer, row.encoder, row.audioEncoder], [container, encoder, audio]);
	}
	assert.throws(() => snapshotFramescaperNativeRenderDeliveryRequestNativeMedia({
		kind: 'encoded-legacy-video', format: 'arbitrary-muxer',
	}), RangeError);
});
