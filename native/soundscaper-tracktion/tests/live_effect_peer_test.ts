/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { createTracktionOfflineRender } from '../../../desktop/tracktion-offline-effects.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { monitorPipeWireOutput } from './pipewire_fixture.ts';
import { wavFixture } from './wave_fixture.ts';

void test('Tracktion delivers isolated live effect PCM through the native device and closes the retained host', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const identity = { format: 'clap', stableId: 'org.soundscaper.fixture.live-gain', sha256: 'a'.repeat(64) };
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-live-effect-'));
	const exchangeDirectory = join(root, 'exchange');
	const options = { executable, projectDirectory: join(root, 'project'), stateDirectory: join(root, 'state'), exchangeDirectory };
	let opened = 0;
	let closed = 0;
	const peer = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 }, () => createTracktionOfflineRender({
		async openStereo(incoming, rate, frames) {
			assert.deepEqual(incoming, identity);
			assert.equal(rate, 48_000);
			assert.equal(frames, 128);
			opened += 1;
			return {
				latencyFrames: 0,
				async process(input, output) {
					for (const [channel, plane] of input.entries()) output[channel]!.set(plane.map(sample => sample * 2));
				},
				async close() { closed += 1; },
			};
		},
	}));
	const monitor = monitorPipeWireOutput(.25, -.125);
	try {
		const asset = '1'.repeat(32);
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture(72_000));
		const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
		assert.ok(track);
		await peer.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Live effect source', start: 0 });
		await peer.request({ kind: 'insertOfflineEffect', revision: 1, trackId: track.id, ...identity });
		const { hosts } = await peer.request({ kind: 'audioHosts' });
		const host = hosts.find(({ name }) => name === 'PipeWire');
		assert.ok(host);
		await peer.request({ kind: 'setAudioSetup', hostId: host.id, inputId: '', outputId: '',
			inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
		await peer.request({ kind: 'prepareOutput' });
		for (let attempt = 0; attempt < 100; ++attempt) {
			if ((await peer.request({ kind: 'transportStatus' })).ready && monitor.receivedFrames() >= 4_096) break;
			await sleep(10);
		}
		assert.ok((await peer.request({ kind: 'transportStatus' })).ready);
		assert.equal(await peer.request({ kind: 'preparePlaybackEffects' }), true);
		assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
		let processed = 0;
		const deadline = performance.now() + 4_000;
		while (performance.now() < deadline && monitor.frameCount() < 40_000) {
			const result = await peer.request({ kind: 'servicePlaybackEffects' });
			processed += result.processed;
			if (!result.playing) break;
			await sleep(1);
		}
		assert.ok(processed >= 320, `the retained host processed ${processed} blocks`);
		assert.ok(monitor.frameCount() >= 40_000, `the device received ${monitor.frameCount()} processed frames`);
		assert.equal((await peer.request({ kind: 'stop' })).playing, false);
		assert.equal(await peer.request({ kind: 'preparePlaybackEffects' }), true);
		assert.equal(opened, 2);
		assert.equal(closed, 1);
	} finally {
		await Promise.all([monitor.close(), peer.close()]);
		await rm(root, { recursive: true, force: true });
	}
	assert.equal(closed, opened);
});
