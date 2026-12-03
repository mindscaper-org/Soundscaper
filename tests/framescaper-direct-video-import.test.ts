/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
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
