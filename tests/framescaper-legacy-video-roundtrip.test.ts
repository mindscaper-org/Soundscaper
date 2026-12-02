/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NATIVE_LEGACY_VIDEO_FORMATS } from '../src/common/editor/native-legacy-video-formats.ts';
import { demuxVideoTiming } from '../src/common/editor/video-timing-demux.ts';
import { encodeWav } from '../src/common/editor/wav.js';
import { FRAMESCAPER_NATIVE_MEDIA_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-domain-runtime-profile.ts';
import { createFramescaperNativeRenderPlanAuthorityNativeMedia } from '../src/framescaper/editor-native-render-plan-authority.ts';
import { createFramescaperProjectNativeMedia } from '../src/framescaper/editor-project-native-media.ts';
import { createFramescaperProjectUnifiedExactRenderPlanNativeMedia } from '../src/framescaper/editor-project-unified-render-plan-native-media.ts';
import { streamFramescaperNativeRgbaFramePackV1 } from '../src/framescaper/native-render-frame-pack-v1.ts';
import { framescaperV20Options } from './helpers/framescaper-model-fixture.ts';

const executable = process.env.FRAMESCAPER_MEDIA_HOST_TEST_BINARY;

for (const row of NATIVE_LEGACY_VIDEO_FORMATS) {
	test(`the linked host encodes and re-imports ${row.id}`, { skip: !executable }, async (context) => {
		const root = await realpath(await mkdtemp(join(tmpdir(), 'framescaper-legacy-roundtrip-')));
		context.after(() => rm(root, { recursive: true, force: true }));
		const options = framescaperV20Options();
		const [picture, audio] = options.clips as [Record<string, unknown>, Record<string, unknown>];
		picture.sequenceFrameCount = 3;
		picture.sourceFrameCount = 3;
		audio.durationFrames = 14_400;
		audio.sourceDurationFrames = 14_400;
		// Exercise 44.1 kHz to 48 kHz conversion in the muxed MPEG-2 profiles.
		options.sampleRate = 44_100;
		const project = createFramescaperProjectNativeMedia(PROFILE, options);
		const delivery = { kind: 'encoded-legacy-video', format: row.id } as const;
		const authority = createFramescaperNativeRenderPlanAuthorityNativeMedia(project, delivery);
		const plan = createFramescaperProjectUnifiedExactRenderPlanNativeMedia(PROFILE, project, authority, delivery);
		const planPath = join(root, 'plan.json');
		const planBytes = JSON.stringify(plan);
		await writeFile(planPath, planBytes);

		const carrierPath = join(root, 'carrier.frames');
		const carrier = await open(carrierPath, 'wx');
		let pack;
		try {
			pack = await streamFramescaperNativeRgbaFramePackV1({
				width: plan.output.canvas.width, height: plan.output.canvas.height,
				frameCount: plan.output.frameCount, frameRate: plan.output.frameRate,
				signal: new AbortController().signal, assertCurrent() {},
				renderFrame(ordinal, pixels) { pixels.fill(30 + ordinal * 13); },
			}, { async write(bytes) { assert.equal((await carrier.write(bytes)).bytesWritten, bytes.length); } });
		} finally {
			await carrier.close();
		}
		const sources = ['--source', carrierPath, '--source-sha256', pack.sha256,
			'--source-byte-length', String(pack.byteLength), '--source-role', 'evaluated-rgba-frame-pack'];
		if (plan.output.includeAudio) {
			const wavPath = join(root, 'audio.wav');
			const samples = Float32Array.from({ length: plan.timebase.sampleDuration }, (_, i) =>
				0.2 * Math.sin(i * 2 * Math.PI * 440 / plan.timebase.sampleRate));
			const wav = encodeWav([samples, samples], { sampleRate: plan.timebase.sampleRate, bitDepth: 16 });
			await writeFile(wavPath, wav);
			sources.push(...sourceGrant(wavPath, wav, 'staged-audio-mix'));
		}
		const output = join(root, `export.${row.format.extension}`);
		const bounds = ['--backend', 'native-cpu', '--scratch', root, '--maximum-output-bytes', '16777216'];
		const encoded = run('--operation', 'media-render', '--plan', planPath, '--plan-sha256', digest(planBytes),
			...sources, ...bounds, '--destination-root', root, '--temporary-output', output);
		const bytes = await readFile(output);
		assert.equal(encoded.byteLength, bytes.length);
		assert.equal(encoded.sha256, digest(bytes));
		const probe = run('--operation', 'probe-video-source', '--source', output, '--source-sha256', digest(bytes));
		assert.equal(probe.characteristics.videoCodec, row.videoCodec);
		assert.equal(probe.videoStreams, 1);
		assert.equal(probe.audioStreams, plan.output.includeAudio ? 1 : 0);
		if (row.id === 'mpeg2-program' || row.id === 'mpeg2-transport') {
			assert.equal(probe.format, row.id === 'mpeg2-program' ? 'mpeg' : 'mpegts');
			assert.equal(probe.characteristics.audioStreams[0]?.codec, 'mp2');
			assert.equal(probe.characteristics.audioStreams[0]?.sampleRate, 48_000);
		}

		const derivative = join(root, 'editing.webm');
		const ingest = run('--operation', 'media-ingest', ...sourceGrant(output, bytes, 'original'),
			...bounds, '--decode-output', derivative);
		assert.equal(ingest.byteLength, (await stat(derivative)).size);
		const imported = await readFile(derivative);
		const editing = run('--operation', 'probe-video-source', '--source', derivative, '--source-sha256', digest(imported));
		assert.equal(editing.characteristics.videoCodec, 'vp9');
		assert.deepEqual([editing.width, editing.height], [probe.width, probe.height]);
		assert.equal(editing.audioStreams, probe.audioStreams);
		const timing = await demuxVideoTiming(new Blob([new Uint8Array(imported)], { type: 'video/webm' }));
		assert.equal(timing.presentationTicks.length, plan.output.frameCount);
		const actualSeconds = Number(timing.presentationTicks.at(-1)! + timing.finalFrameDurationTicks) / timing.timescale;
		const expectedSeconds = plan.output.frameCount * plan.output.frameRate.den / plan.output.frameRate.num;
		assert.ok(Math.abs(actualSeconds - expectedSeconds) < 0.003, `Editing duration ${actualSeconds} ≠ ${expectedSeconds}`);
	});
}

test('interlaced H.262 fields become one progressive picture per source frame', { skip: !executable }, async (context) => {
	const root = await realpath(await mkdtemp(join(tmpdir(), 'framescaper-interlaced-')));
	context.after(() => rm(root, { recursive: true, force: true }));
	const source = join(root, 'interlaced.m2v');
	const output = join(root, 'progressive.webm');
	const fixture = new URL('../native/framescaper-media-host/tests/fixtures/interlaced-64x64-25fps-12frames.m2v.b64', import.meta.url);
	const bytes = Buffer.from(await readFile(fixture, 'utf8'), 'base64');
	await writeFile(source, bytes);
	run('--operation', 'media-ingest', ...sourceGrant(source, bytes, 'original'),
		'--backend', 'native-cpu', '--scratch', root, '--maximum-output-bytes', '65536', '--decode-output', output);
	const timing = await demuxVideoTiming(new Blob([new Uint8Array(await readFile(output))], { type: 'video/webm' }));
	assert.equal(timing.presentationTicks.length, 12);
	assert.deepEqual(timing.nominalRate, { num: 25, den: 1 });
});

function digest(value: Uint8Array | string): string {
	return createHash('sha256').update(value).digest('hex');
}

function sourceGrant(path: string, bytes: Uint8Array, role: string): string[] {
	return ['--source', path, '--source-sha256', digest(bytes),
		'--source-byte-length', String(bytes.byteLength), '--source-role', role];
}

function run(...args: string[]) {
	const result = spawnSync(executable!, args, { encoding: 'utf8', timeout: 45_000 });
	assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${String(result.error ?? '')}`);
	return JSON.parse(result.stdout) as {
		byteLength: number; sha256: string; width: number; height: number; videoStreams: number; audioStreams: number;
		format: string; characteristics: { videoCodec: string; audioStreams: { codec: string; sampleRate: number }[] };
	};
}
