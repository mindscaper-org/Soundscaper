/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { removePipeWireFixtureSource, restorePipeWireFixtureSource } from './pipewire_fixture.ts';

void test('Tracktion streams a live stereo input without recording an Edit clip', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-live-input-'));
	try {
		const peer = launchTracktionPeer({ executable, mode: 'create', sampleRate: 48_000, projectDirectory: join(root, 'project'),
			stateDirectory: join(root, 'state'), exchangeDirectory: join(root, 'exchange') });
		try {
			const { hosts } = await peer.request({ kind: 'audioHosts' });
			const host = hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { inputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const input = inputs.find(({ name }) => name === 'tracktion.test.microphone');
			assert.ok(input);
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: input.id, outputId: '', inputChannel: 0,
				outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
			assert.deepEqual(await peer.request({ kind: 'openCapture', channelCount: 2 }), { channelCount: 2, sampleRate: 48_000 });
			let frames = 0;
			let audibleFrames = 0;
			const deadline = performance.now() + 3_000;
			while (frames < 4096 && performance.now() < deadline) {
				const block = await peer.request({ kind: 'readCapture', frames: 256 });
				assert.equal(block.frame, frames);
				if (!block.frames) { await sleep(4); continue; }
				const data = Buffer.from(block.pcm, 'base64');
				assert.equal(data.length, 256 * 2 * 4);
				for (let offset = 0; offset < data.length; offset += 8) {
					if (Math.abs(data.readFloatLE(offset)) > 0.03 && Math.abs(data.readFloatLE(offset + 4)) > 0.03) audibleFrames++;
				}
				frames += block.frames;
			}
			assert.equal(frames, 4096);
			assert.ok(audibleFrames > 2048, 'The stream contains the PipeWire generator in both planes.');
			const project = await peer.request({ kind: 'project', offset: 0 });
			assert.equal(project.tracks[0]?.clipCount, 0);
			assert.equal(project.revision, 0);
			removePipeWireFixtureSource();
			try {
				const lossDeadline = performance.now() + 3_000;
				let ended = false;
				while (!ended && performance.now() < lossDeadline) {
					const block = await peer.request({ kind: 'readCapture', frames: 256 });
					assert.equal(block.frame, frames);
					frames += block.frames;
					ended = block.ended;
					if (!ended && !block.frames) await sleep(4);
				}
				assert.ok(ended, 'Tracktion drains complete input blocks and reports device loss.');
			} finally { restorePipeWireFixtureSource(); }
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
