/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildVideoFfmpegArgs } from '../src/common/editor/video-ffmpeg.js';

test('a version 1 sequential export preserves a leading gap, source trim and staged mix', () => {
	const plan = {
		version: 1,
		format: 'mp4',
		container: 'mp4',
		durationSeconds: 1.5,
		canvas: { width: 320, height: 180, frameRate: 30, backgroundColor: '#223344' },
		codecs: { videoEncoder: 'libx264', audioEncoder: 'aac', pixelFormat: 'yuv420p' },
		inputs: [
			{ kind: 'video-source', inputIndex: 0, sourceId: 'camera' },
			{ kind: 'staged-audio-mix', inputIndex: 1 },
		],
		segments: [
			{ kind: 'black', durationSeconds: 0.5 },
			{
				kind: 'video', inputIndex: 0, sourceId: 'camera', sourceStartTimeSeconds: 1,
				sourceEndTimeSeconds: 3, playbackRate: 2, durationSeconds: 1,
			},
		],
		filterPlan: { audio: { strategy: 'staged-mix' } },
	};
	const args = buildVideoFfmpegArgs(plan, {
		videoInputPaths: { camera: '/staged/camera.mp4' }, audioInputPath: '/staged/mix.wav',
	}, '/out.mp4') as string[];
	assert.deepEqual(args.slice(0, 4), ['-i', '/staged/camera.mp4', '-i', '/staged/mix.wav']);
	const graph = args[args.indexOf('-filter_complex') + 1]!;
	assert.match(graph, /color=c=0x223344:s=320x180:r=30:d=0\.5,format=pix_fmts=yuv420p,setsar=1\[video_segment_0\]/u);
	assert.match(graph, /\[0:v:0\]trim=start=1:end=3,setpts=\(PTS-STARTPTS\)\/2,[^;]+\[video_segment_1\]/u);
	assert.match(graph, /\[video_segment_0\]\[video_segment_1\]concat=n=2:v=1:a=0\[video_out\]/u);
	assert.match(graph, /\[1:a:0\]atrim=start=0:duration=1\.5,asetpts=PTS-STARTPTS\[audio_out\]/u);
	assert.deepEqual(args.filter((_, index) => args[index - 1] === '-map'), ['[video_out]', '[audio_out]']);
});
