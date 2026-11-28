/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { registerTracktionSnapshotRenderIpc, tracktionRenderArchiveChannels } from '../../../desktop/tracktion-snapshot-render.ts';
import { inspectWavBlobPcm } from '../../../src/common/editor/wav-import.js';
import { legacySoundscaperArchive } from './legacy_project_fixture.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

void test('Tracktion returns the exact stereo float mix for the requested frame interval', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-float-'));
	const exchange = join(root, 'exchange');
	const asset = 'a'.repeat(32);
	try {
		await mkdir(join(exchange, 'input'), { recursive: true });
		await mkdir(join(exchange, 'output'));
		await writeFile(join(exchange, 'input', `${asset}.wav`), wavFixture(1024));
		const peer = launchTracktionPeer({ executable, exchangeDirectory: exchange, projectDirectory: join(root, 'project'),
			stateDirectory: join(root, 'state'), mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await peer.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Reference', start: 64 });
			await peer.request({ kind: 'setTrackMix', revision: 1, trackId: track.id, gainDb: -7, pan: 0, muted: false, solo: false });
			// Listening settings leave both the Edit revision and exported samples intact.
			assert.equal((await peer.request({ kind: 'setPlaybackMonitoring', enabled: true, gain: 0, rate: 1 })).playing, false);
			await peer.request({ kind: 'renderPcm', revision: 2, start: 31, end: 117, asset });
			const wav = await readFile(join(exchange, 'output', `${asset}.wav`));
			const descriptor = await inspectWavBlobPcm(new Blob([Uint8Array.from(wav)]));
			assert.equal(descriptor.sampleFormat, 'float32');
			const pcm = waveData(wav);
			assert.equal(pcm.length, 86 * 8);
			assert.deepEqual(pcm.subarray(0, 33 * 8), Buffer.alloc(33 * 8));
			const gain = 10 ** (-7 / 20);
			assert.ok(Math.abs(pcm.readFloatLE(33 * 8) - 0.125 * gain) < 1e-7);
			assert.ok(Math.abs(pcm.readFloatLE(33 * 8 + 4) + 0.0625 * gain) < 1e-7);

			const tailed = 'e'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 2, start: 31, end: 117, clipInput: { end: 93, isolateStart: false }, asset: tailed });
			const tailedPcm = waveData(await readFile(join(exchange, 'output', `${tailed}.wav`)));
			assert.equal(tailedPcm.length, pcm.length);
			assert.deepEqual(tailedPcm.subarray(0, 62 * 8), pcm.subarray(0, 62 * 8));
			assert.deepEqual(tailedPcm.subarray(62 * 8), Buffer.alloc(24 * 8));

			const stacked = 'b'.repeat(32);
			await peer.request({ kind: 'setTrackMix', revision: 2, trackId: track.id, gainDb: 6, pan: 0, muted: false, solo: false });
			for (let revision = 3; revision < 7; revision++) {
				await peer.request({ kind: 'duplicateTrack', revision, trackId: track.id });
			}
			await peer.request({ kind: 'renderPcm', revision: 7, start: 64, end: 117, asset: stacked });
			const stackedPcm = waveData(await readFile(join(exchange, 'output', `${stacked}.wav`)));
			assert.ok(Math.abs(stackedPcm.readFloatLE(0) - 5 * 0.125 * 10 ** (6 / 20)) < 1e-6, 'Float exchange keeps headroom above full scale');

			const long = 'd'.repeat(32);
			const end = 8 * 1024 * 1024 + 1;
			await assert.rejects(peer.request({ kind: 'renderPcm', revision: 7, start: 0, end, asset: long }), /exceeds 64 MiB/u);
			await peer.request({ kind: 'renderPcmFile', revision: 7, start: 0, end, asset: long });
			const longWav = await inspectWavBlobPcm(await openAsBlob(join(exchange, 'output', `${long}.wav`)));
			assert.equal(longWav.frameCount, end);
			assert.equal(longWav.sampleFormat, 'float32');
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

void test('Cancelling the desktop snapshot export closes its peer and removes the staged Edit', async () => {
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-cancel-'));
	const owner = {};
	const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
	const invoke = async (channel: string, request: unknown) => {
		const handler = handlers.get(channel);
		assert.ok(handler);
		return await handler(null, request);
	};
	let enteredRender!: () => void;
	const waiting = new Promise<void>((resolve) => { enteredRender = resolve; });
	const service = registerTracktionSnapshotRenderIpc({
		scratchRoot: root,
		async startPeer() {
			let abortRender!: (error: Error) => void;
			const render = new Promise<never>((_, reject) => { abortRender = reject; });
			return {
				request() { enteredRender(); return render; },
				async close() { abortRender(new Error('The native render peer closed.')); },
			};
		},
	}, { handle: (channel, handler) => { handlers.set(channel, handler); }, documentFor: () => owner });
	try {
		const bytes = new Uint8Array(await (await legacySoundscaperArchive()).arrayBuffer());
		const { writeId } = await invoke(tracktionRenderArchiveChannels.begin,
			{ maximumBytes: bytes.byteLength, start: 64, end: 128 }) as { writeId: string };
		await invoke(tracktionRenderArchiveChannels.write, { writeId, offset: 0, bytes });
		const result = invoke(tracktionRenderArchiveChannels.finish, writeId);
		await Promise.race([waiting, result]);
		await Promise.all([assert.rejects(result, /native render peer closed/u), invoke(tracktionRenderArchiveChannels.abort, writeId)]);
		assert.deepEqual(await readdir(root), []);
	} finally {
		await service.dispose();
		await rm(root, { recursive: true, force: true });
	}
});
