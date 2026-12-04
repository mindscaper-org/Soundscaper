/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { validateFileChoice, mimeTypeForPath } from '../desktop/validation.js';
import { createImportVideoFile } from '../src/common/editor/controller/import/internal/source-import.ts';
import { probeImportedVideoTiming } from '../src/common/editor/controller/import/internal/video-import-timing-probe.ts';
import { isWorkspaceImportFile } from '../src/common/editor/ui/workspace/workspace-file-routing.js';
import { isAudioEditorVideoFile } from '../src/common/editor/video-media.js';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { createFixture } from './helpers/audio-editor-source-import-fixture.ts';

test('ordinary video selection recognizes Matroska even if the browser supplies no MIME type', () => {
	const file = new File([], 'camera.MKV');
	assert.equal(isWorkspaceImportFile(file), true);
	assert.equal(isAudioEditorVideoFile(file), true);
	assert.equal(mimeTypeForPath(file.name), 'video/x-matroska');
	for (const purpose of ['project', 'media', 'audio-video', 'video']) {
		const filters: Array<{ extensions: string[] }> = validateFileChoice({ purpose, multiple: false }).filters;
		assert.ok(filters.some(filter => filter.extensions.includes('mkv')));
	}
});

test('ordinary video selection recognizes the registered Matroska type without a filename suffix', () => {
	const file = new File([], 'camera', { type: 'video/matroska' });
	assert.equal(isWorkspaceImportFile(file), true);
});

test('ordinary video selection recognizes QuickTime and M4V files by their MIME type alone', () => {
	for (const type of ['video/quicktime', 'video/x-m4v']) {
		assert.equal(isWorkspaceImportFile(new File([], 'camera', { type })), true, type);
	}
});

test('ordinary AVC import keeps the source and its exact timing without a video decode pass', async () => {
	const reference = videoTimingProbeMedia.find(media => media.id === 'cfr-25fps-mp4-v1')!;
	const file = new File([Uint8Array.from(reference.file.buffer)], reference.file.name, { type: reference.file.mimeType });
	const fixture = createFixture();
	const fullProbes: string[] = [];
	const importVideo = createImportVideoFile({
		...fixture.runtime,
		helperTimingProbe: { id: 'native-helper', async probe() { fullProbes.push('native'); throw new Error('native'); } },
		ffmpeg: { ...fixture.runtime.ffmpeg, async probeVideoTiming() { fullProbes.push('ffmpeg'); throw new Error('ffmpeg'); } },
	});
	const result = await importVideo(file);
	await fixture.finishDerivatives();
	const source = fixture.addedSources.find(value => value.id === result.sourceId);
	assert.deepEqual(fullProbes, []);
	assert.equal(source?.mimeType, 'video/mp4');
	assert.equal(source?.contentSha256, reference.sourceSha256);
	assert.deepEqual(source?.timingDecision, { mode: 'exact', backend: 'container', rate: reference.nominalRate });
	assert.equal((source?.timingAsset as { sha256?: string })?.sha256, reference.timingSha256);
});

test('ordinary video import keeps the container MIME type when the file picker leaves it unspecified', async () => {
	const webm = videoTimingProbeMedia.find(media => media.id === 'vfr-irregular-webm-v1')!;
	const mp4 = videoTimingProbeMedia.find(media => media.id === 'cfr-25fps-mp4-v1')!;
	for (const { reference, name, type, expected } of [
		{ reference: webm, name: 'Recording.WEBM', type: '', expected: 'video/webm' },
		{ reference: mp4, name: 'Recording.mov', type: '', expected: 'video/quicktime' },
		{ reference: webm, name: 'Recording.mkv', type: 'application/octet-stream', expected: 'video/x-matroska' },
		{ reference: webm, name: 'Recording', type: 'video/matroska', expected: 'video/x-matroska' },
	]) {
		const fixture = createFixture();
		const file = new File([Uint8Array.from(reference.file.buffer)], name, { type });
		const result = await createImportVideoFile(fixture.runtime)(file);
		assert.equal(fixture.addedSources.find(value => value.id === result.sourceId)?.mimeType, expected, name);
		await fixture.finishDerivatives();
	}
});

test('an original without an audio track imports without initializing an audio device', async () => {
	const reference = videoTimingProbeMedia.find(media => media.id === 'cfr-25fps-mp4-v1')!;
	const file = new File([Uint8Array.from(reference.file.buffer)], reference.file.name, { type: reference.file.mimeType });
	const fixture = createFixture();
	const result = await createImportVideoFile({
		...fixture.runtime,
		engine: { ...fixture.runtime.engine, async getAudioContext() {
			throw new Error('The system audio device is unavailable.');
		} },
	})(file);
	assert.equal(result.audioSourceId, null);
	assert.equal(result.notice, undefined);
	assert.equal(fixture.commits.length, 1);
	await fixture.finishDerivatives();
});

test('import still prefers decoded timing when the last Matroska picture lacks a declared duration', async () => {
	const reference = videoTimingProbeMedia.find(media => media.id === 'vfr-irregular-webm-v1')!;
	const file = new Blob([Uint8Array.from(reference.file.buffer)], { type: reference.file.mimeType });
	const timing = await probeImportedVideoTiming(file, [{ id: 'native-helper', async probe() {
		return { timescale: 1000, presentationTicks: [0n, 38n, 102n], finalFrameDurationTicks: 45n, nominalRate: { num: 25, den: 1 } };
	} }]);
	assert.equal(timing.decision, 'timing-asset');
	assert.equal(timing.backend, 'native-helper');
	assert.equal(timing.timing.finalFrameDurationTicks, 45n);
});


test('direct AVC import preserves the source timecode reported by a decoder for a MOV with a timecode track', async () => {
	// FFmpeg color=size=32x24:rate=25, two libx264 ultrafast yuv420p frames, -timecode 01:02:03:04.
	const bytes = gunzipSync(Buffer.from([
		'H4sIAAAAAAACA61UvY8jNRT3ZPcQB3taQEHsSVsYEVZX7M7OTEK0u9JIHMvdpbiTInRchYgc25MZZTwzsZ2vkxALokCioUCA',
		'qCho+AuokCgogIIWDtFQgKCBmio8TyaXSTjBSvAS2+89vy8//zwIoWqgp9lAY4xQBc1X9PA4Yhzk1wQjGln9D4C//dCF2az9',
		'47XfPv/lXuuz9/e/x/ee+f2Pidds4ANMU8mxC6ysu84RrrvcPQ6OYaNlg8Hhrfa1GwcNfPXOKVgyTmHjNM2mMQ809hynfuA5',
		'Xh2UodbZyeHheDy2R1BBGpPETmXv0GSxQy1isEkzHaWJOsGUdAn1HSx54LuY8W6c0r7vnMAPk4TEU8WNhAX3WUSwGnaBc3Cm',
		'pmAOc0cy37UdMIEJi2jCWcfEMh4dSZIe990mpqFMBemAq4u15HEcKbA4mhwxqoGhAwEz44TdTRPue+6+6+KAKN3JVD/KwKkI',
		'MMg6aRAobpx0KMFBwWacpn0SgtBZ6lQcUb5UODiReQoaCaJNGVGiuYwJGIG+Gw8lmXZoKjKSFwS90ZJECYQAQ0mMTSCJ4CbU',
		'mEe9UGfA9fkUtn3vuQXbEVECIlaUJ5wOTazc3/REchWaTlOfygCLLjTCtBIE36vbDh6Y9L5jN4HNTJx8JRO/eQyM0jzzGzjK',
		'oKtwd9D0BtzQwHfQGWBti7/91sneFXSx8vV3r4J84epHeO8dWEORpiNQxGIUMrRCG7/C1EYWMv8lWatW6/Lz6B9pA0D+Bhy4',
		'D/wrup/n3HhAtPbfPM+T1zyrnVyscaYVrLs8Vrrk0S75VqHDgWmOFtTUUYGNnwXA2EQSbL0fHoxN9PosFw5CFkvDiDCWo/wh',
		'L2nrjnlXLZKwmIOR9S7clklUHYk8aLn0/UUgBoGGMsblQI++SDS5HwfV2DzOLpsXvjjKVuFnrqqmdDcG/hOlFSvZvEdG1C23',
		'7vr1W+38zGZgaFsL2NbC4smbYN907Lpru46H46hrPg+l0nZmphE2WJ1aL3zxyOwn9FQP1h+e/TN73FypZSZv+4m9jy20GX67',
		'/RVYP5YRlRX5zdhROr+kRU2VeT2oCrWX9Wbsgo6u6Sqlvbul2kycENaL81g0Lfldgb2X1gBYWfX9DwBc0jkAaH3zb2AryCmD',
		'rQDrfdq+HQl+Ch/8Jd5kgbc3e3O87fRAMS/yDJ3lH4Q59jSf6HOeq1nktTUV0RLpC2aW06WbQxoxgm/Alz1/Ev8zutGHBbob',
		'a+iulbpirXaxgi4XiF1Dm1V0+EHIWoxqCVmbS90Komownh4ybW7y8qdqLNGll7+E5xPA83Gb8HycvwAoa6UmAQgAAA==',
	].join(''), 'base64'));
	const startTimecode = { hours: 1, minutes: 2, seconds: 3, frames: 4, dropFrame: false, negative: false };
	const file = new File([Uint8Array.from(bytes)], 'Camera.mov', { type: 'video/quicktime' });
	const result = await probeImportedVideoTiming(file, [{ id: 'native-helper', async probe() {
		return { timescale: 25, presentationTicks: [0n, 1n], finalFrameDurationTicks: 1n,
			nominalRate: { num: 25, den: 1 }, characteristics: { startTimecode } };
	} }]);
	assert.equal(result.decision, 'timing-asset');
	assert.deepEqual(result.characteristics.startTimecode, startTimecode);
});
