/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { readTracktionProjectRequest } from '../../../desktop/tracktion-project-request.ts';
import { monitorPipeWireOutput } from './pipewire_fixture.ts';
import { wavFixture } from './wave_fixture.ts';

void test('Tracktion only accepts an explicit opt-in for Play once', () => {
	const play = { sessionId: 'a'.repeat(32), kind: 'play', frame: 0 } as const;
	assert.deepEqual(readTracktionProjectRequest(play), play);
	assert.deepEqual(readTracktionProjectRequest({ ...play, withoutLoop: true }), { ...play, withoutLoop: true });
	assert.throws(() => readTracktionProjectRequest({ ...play, withoutLoop: false }), /explicit opt-in/u);
	assert.throws(() => readTracktionProjectRequest({ ...play, kind: 'seek', withoutLoop: true }), /unsupported field/u);
});

void test('Tracktion admits a positive playback selection with exact frame bounds', () => {
	const selection = { sessionId: 'a'.repeat(32), kind: 'playSelection', start: 100, end: 101 } as const;
	assert.equal(readTracktionProjectRequest(selection).kind, 'playSelection');
	assert.throws(() => readTracktionProjectRequest({ ...selection, end: 100 }), /range is empty/u);
	assert.throws(() => readTracktionProjectRequest({ ...selection, start: 0.5 }), /nonnegative safe integer/u);
	assert.throws(() => readTracktionProjectRequest({ ...selection, withoutLoop: true }), /unsupported field/u);
});

void test('Tracktion keeps a saved short loop during Play Selection and Play once', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-short-loop-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const options = { executable, exchangeDirectory, projectDirectory, stateDirectory: join(root, 'state') };
	const asset = 'a'.repeat(32);
	const edit = join(projectDirectory, 'project.tracktionedit');
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', asset + '.wav'), wavFixture(48_000));
		const created = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Reference', start: 0 });
			await created.request({ kind: 'save', revision: 1 });
		} finally { await created.close(); }

		const original = await readFile(edit, 'utf8');
		const bounds = '<TRANSPORT looping="1" loopPoint1="0.25" loopPoint2="0.255"/>';
		assert.match(original, /<TRANSPORT\/>/u);
		await writeFile(edit, original.replace('<TRANSPORT/>', bounds));
		const monitor = monitorPipeWireOutput();
		const clockBy = performance.now() + 3_000;
		while (monitor.receivedFrames() < 65_536 && performance.now() < clockBy) await sleep(20);
		const peer = launchTracktionPeer({ ...options, mode: 'open' });
		try {
			assert.ok(monitor.receivedFrames() >= 65_536);
			const host = (await peer.request({ kind: 'audioHosts' })).hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const output = outputs.find(({ name }) => name === 'tracktion.test.speakers');
			assert.ok(output);
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: '', outputId: output.id,
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
			let ready = await peer.request({ kind: 'prepareOutput' });
			const deadline = performance.now() + 3_000;
			while (!ready.ready && performance.now() < deadline) {
				await sleep(20);
				ready = await peer.request({ kind: 'transportStatus' });
			}
			assert.equal(ready.ready, true);
			const play = { kind: 'play', frame: 0 } as const;
			await assert.rejects(peer.request(play), /saved loop.*too short/iu);
			assert.equal(ready.shortPlaybackLoop, true);
			const initial = await peer.request({ kind: 'transportObservation' });
			assert.equal(initial.playing, false);
			assert.equal(initial.frame, 0);
			async function stoppedTransport() {
				const stoppedBy = performance.now() + 3_000;
				let state = await peer.request({ kind: 'transportObservation' });
				while (state.playing && performance.now() < stoppedBy) {
					await sleep(20);
					state = await peer.request({ kind: 'transportObservation' });
				}
				assert.equal(state.playing, false);
				return state;
			}
			const selected = { start: 4_101, end: 19_203 };
			const selectionBefore = monitor.frameCount();
			assert.equal((await peer.request({ kind: 'playSelection', ...selected })).playing, true);
			const selectionStop = await stoppedTransport();
			assert.equal(selectionStop.frame, selected.end);
			assert.equal(selectionStop.shortPlaybackLoop, true);
			const selectionFrames = monitor.frameCount() - selectionBefore;
			assert.ok(selectionFrames > selected.end - selected.start - 256 && selectionFrames <= selected.end - selected.start,
				`Play Selection must stop at the exclusive end frame, observed ${selectionFrames} matching frames`);
			const heardBefore = monitor.frameCount();
			const started = await peer.request({ ...play, withoutLoop: true });
			assert.equal(started.playing, true);
			await peer.request({ kind: 'save', revision: 0 });
			const state = await stoppedTransport();
			assert.equal(state.frame, 48_000);
			assert.equal(state.shortPlaybackLoop, true);
			assert.equal(state.loopOrPunchRecording, true);
			assert.ok(monitor.frameCount() - heardBefore > 44_000, 'Play once reaches the whole clip');
			const saved = await readFile(edit, 'utf8');
			assert.match(saved, /looping="1"/u);
			assert.match(saved, /loopPoint1="0.25"/u);
			assert.match(saved, /loopPoint2="0.255"/u);
		} finally {
			await monitor.close();
			await peer.close();
		}
		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try { assert.equal((await reopened.request({ kind: 'transportObservation' })).shortPlaybackLoop, true); }
		finally { await reopened.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});
