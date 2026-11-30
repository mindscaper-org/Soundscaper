/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMacroStagedRenderer } from '../src/common/editor/controller/effects/internal/macro/macro-staged-renderer.ts';
import { createExportSnapshotRenderer } from '../src/common/editor/controller/export/export-snapshot-renderer.ts';
import { admitTimePitchCacheProject } from '../src/common/editor/controller/source/internal/time-pitch-cache-project-admission.ts';
import { resampleBuffer } from '../src/common/editor/controller/source/source-audio.ts';
import { createAudioPreviewProject } from '../src/common/editor/engine/audio-preview-project.ts';
import { createBuffer } from './helpers/effect-result-service-fixture.ts';

test('staged macro audio renders without entering committed-document cache admission', async () => {
	const project = createAudioPreviewProject({ sampleRate: 44_100, sources: [], clips: [], tracks: [] });
	const sources = new Map<string, unknown>();
	const rendered = { channels: [new Float32Array([0.2, -0.3])] };
	let loaded = false;
	let disposed = false;
	let preparations = 0;
	const renderer = createExportSnapshotRenderer({
		options: {}, sourceBuffers: new Map(), taskProgress: null,
		prepareCommittedTimePitchCaches: async (snapshot: unknown) => {
			preparations += 1;
			admitTimePitchCacheProject(snapshot);
		},
		createCacheAwareRenderEngine: () => ({
			loadProject(snapshot: unknown, buffers: unknown) {
				assert.equal(snapshot, project);
				assert.equal(buffers, sources);
				loaded = true;
			},
			renderMix: () => Promise.resolve(rendered),
			dispose: () => { disposed = true; },
		}),
		throwIfAborted: () => undefined, updateExportProgress: () => undefined,
	});
	assert.equal(await createMacroStagedRenderer(renderer.renderSnapshot)(project, {}, sources), rendered);
	assert.equal(preparations, 0);
	assert.equal(loaded, true);
	assert.equal(disposed, true);
});

test('a planar product render supplies the buffered delivery resampler with its original sample geometry', async () => {
	const channels = [new Float32Array(768).fill(0.125), new Float32Array(768).fill(-0.25)];
	const renderer = createExportSnapshotRenderer({
		options: { renderProductAudioMix: async () => ({ sampleRate: 768_000, frameCount: 768, channels }) },
		sourceBuffers: new Map(), taskProgress: null,
		prepareCommittedTimePitchCaches: async () => { assert.fail('Product renders own timeline preparation.'); },
		createCacheAwareRenderEngine: () => assert.fail('Product renders own timeline audio.'),
		throwIfAborted: () => undefined, updateExportProgress: () => undefined,
	});
	const rendered = await renderer.renderSnapshot({}, {}, new Map(), null, null, false, { startFrame: 0, endFrame: 768 });
	const converted = await resampleBuffer(rendered, 48_000, {
		createBuffer: (count, length, rate) => createBuffer(Array.from({ length: count }, () => new Float32Array(length)), rate),
	}, {
		decodedAudioEmpty: 'empty', decodedChannelLengthsMismatch: 'invalid length',
		audacityProjectTooLong: 'too long', audioBufferUnsupported: 'unsupported',
	}, 48);
	assert.equal(converted.length, 48);
	assert.equal(converted.numberOfChannels, 2);
	assert.ok(Math.abs(converted.getChannelData(0)[24]! - 0.125) < 1e-6);
	assert.ok(Math.abs(converted.getChannelData(1)[24]! + 0.25) < 1e-6);
});
