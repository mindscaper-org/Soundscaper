/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { monitorPipeWireOutput } from './pipewire_fixture.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

void test('Tracktion refuses a monitored take while its guide media is missing and retries after restoration', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-missing-record-guide-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const media = join(projectDirectory, 'media');
	const launch = { executable, exchangeDirectory, projectDirectory, stateDirectory: join(root, 'settings') };
	const asset = 'a'.repeat(32);
	const source = wavFixture(48_000);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), source);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [guide] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(guide);
			await created.request({ kind: 'importFile', revision: 0, trackId: guide.id, asset, name: 'Guide', start: 0 });
			await created.request({ kind: 'addTrack', revision: 1, name: 'Take target' });
			await created.request({ kind: 'save', revision: 2 });
		} finally { await created.close(); }

		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		const monitor = monitorPipeWireOutput();
		try {
			const clockBy = performance.now() + 3_000;
			while (monitor.receivedFrames() < 65_536 && performance.now() < clockBy) await sleep(20);
			assert.ok(monitor.receivedFrames() >= 65_536, 'the monitor is clocked before recording');
			const project = { kind: 'project', offset: 0 } as const;
			const before = await peer.request(project);
			const [guide, take] = before.tracks;
			assert.ok(guide && take);
			const host = (await peer.request({ kind: 'audioHosts' })).hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { inputs, outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const input = inputs.find(({ name }) => name === 'tracktion.test.microphone');
			const output = outputs.find(({ name }) => name === 'tracktion.test.speakers');
			assert.ok(input && output);
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: input.id, outputId: output.id,
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });

			const [name] = await readdir(media);
			assert.ok(name);
			const managed = join(media, name);
			const unavailable = join(root, 'temporarily-unavailable.wav');
			await rename(managed, unavailable);
			const start = { kind: 'startRecording', revision: before.revision, trackId: take.id, frame: 0 } as const;
			await assert.rejects(peer.request(start), /recording guide media is unavailable/u);
			assert.deepEqual(await readdir(media), [], 'refusal creates no recording file');
			assert.deepEqual(await peer.request(project), before, 'refusal leaves the Edit and history unchanged');
			const status = await peer.request({ kind: 'transportObservation' });
			assert.equal(status.recording, false);
			assert.equal(status.playing, false);

			// Let Tracktion's reader thread observe the missing guide before restoring it.
			await sleep(300);
			await rename(unavailable, managed);
			const heardBefore = monitor.frameCount();
			assert.equal((await peer.request(start)).recording, true, 'the same Edit can retry the take');
			const observation = { kind: 'transportObservation' } as const;
			const deadline = performance.now() + 4_000;
			let capture = await peer.request(observation);
			while (capture.recording && capture.frame < 50_000 && performance.now() < deadline) {
				await sleep(25);
				capture = await peer.request(observation);
			}
			assert.ok(capture.recording && capture.frame >= 50_000, 'the microphone actually advances the take');
			const result = await peer.request({ kind: 'finishRecording', revision: before.revision, discard: false });
			assert.ok(result.itemId);
			const heard = monitor.frameCount() - heardBefore;
			assert.ok(heard > 40_000, `the retried take heard ${heard} of the 48,000 guide frames`);
			const names = await readdir(media);
			assert.equal(names.length, 2);
			const captured = names.find(file => file !== name);
			assert.ok(captured);
			assert.ok(waveData(await readFile(join(media, captured))).some(byte => byte !== 0));
			assert.deepEqual(await readFile(managed), source);
			const undo = await peer.request({ kind: 'undo', revision: result.revision });
			assert.deepEqual((await peer.request(project)).tracks, before.tracks);
			const redo = await peer.request({ kind: 'redo', revision: undo.revision });
			await peer.request({ kind: 'save', revision: redo.revision });
		} finally {
			await monitor.close();
			await peer.close();
		}
		const reopened = launchTracktionPeer({ ...launch, mode: 'open' });
		try { assert.deepEqual((await reopened.request({ kind: 'project', offset: 0 })).tracks.map(({ clipCount }) => clipCount), [1, 1]); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
