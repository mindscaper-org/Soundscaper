/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { readTracktionProjectRequest } from '../../../desktop/tracktion-project-request.ts';
import { removePipeWireFixtureSink, removePipeWireFixtureSource } from './pipewire_fixture.ts';

test('Tracktion accepts only explicit opt-in for a single take outside saved modes', () => {
	const request = { kind: 'startRecording', sessionId: 'a'.repeat(32), revision: 0, trackId: '3', frame: 256 } as const;
	assert.deepEqual(readTracktionProjectRequest(request), request);
	const optIn = { ...request, withoutLoopOrPunch: true };
	assert.deepEqual(readTracktionProjectRequest(optIn), optIn);
	for (const invalid of [false, 'true', 1])
		assert.throws(() => readTracktionProjectRequest({ ...request, withoutLoopOrPunch: invalid }), /explicit opt-in/u);
});

test('Tracktion preserves loop and punch modes around an explicitly unlooped take', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-recording-modes-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const file = join(projectDirectory, 'project.tracktionedit');
	const launch = { executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'settings') };
	try {
		await mkdir(exchangeDirectory);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try { await created.request({ kind: 'save', revision: 0 }); }
		finally { await created.close(); }
		const initial = await readFile(file, 'utf8');
		const armed = initial.replace('<TRANSPORT/>', '<TRANSPORT looping="1" recordPunchInOut="1" loopPoint1="0.25" loopPoint2="0.5"/>');
		assert.notEqual(armed, initial);
		await writeFile(file, armed);
		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			const observation = () => peer.request({ kind: 'transportObservation' });
			assert.equal((await observation()).loopOrPunchRecording, true);
			const { revision, tracks: [track] } = await peer.request({ kind: 'project', offset: 0 });
			assert.ok(track);
			const host = (await peer.request({ kind: 'audioHosts' })).hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { inputs, outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const input = inputs.find(({ name }) => name === 'tracktion.test.microphone');
			const output = outputs.find(({ name }) => name === 'tracktion.test.speakers');
			assert.ok(input && output);
			const profile = { hostId: host.id, inputId: input.id, outputId: output.id,
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 } as const;
			const start = { kind: 'startRecording', revision, trackId: track.id, frame: 36_000 } as const;
			const single = { ...start, withoutLoopOrPunch: true } as const;
			await assert.rejects(peer.request(start), /turn off loop or punch/u);
			await peer.request({ kind: 'useAudioProfile', ...profile, inputChannel: 63 });
			await assert.rejects(peer.request(single), /recording input/u);
			assert.equal((await observation()).loopOrPunchRecording, true, 'failed arming restores both saved modes');
			await peer.request({ kind: 'setAudioSetup', ...profile });
			removePipeWireFixtureSink();
			const discard = await peer.request(single);
			assert.equal(discard.recording, true);
			assert.equal(discard.ready, false, 'the explicit single take also works on the input-only route');
			assert.equal(discard.loopOrPunchRecording, undefined);
			assert.equal((await peer.request({ kind: 'finishRecording', revision, discard: true })).itemId, null);
			assert.equal((await observation()).loopOrPunchRecording, true, 'Discard restores the saved modes');
			assert.equal(await readFile(file, 'utf8'), armed);
			assert.equal((await peer.request(single)).recording, true);
			const captureBy = performance.now() + 3_000;
			let transport = await observation();
			while (transport.frame < 44_192 && performance.now() < captureBy) {
				await sleep(20);
				transport = await observation();
			}
			assert.ok(transport.frame >= 44_192, 'the take records beyond the saved loop bounds');
			removePipeWireFixtureSource();
			const recoveryBy = performance.now() + 3_000;
			while (transport.recording && performance.now() < recoveryBy) {
				await sleep(20);
				transport = await observation();
			}
			assert.equal(transport.recording, false);
			assert.equal(transport.loopOrPunchRecording, true, 'automatic take recovery restores the saved modes');
			assert.ok(transport.interruptedTake?.itemId);
			const capturedRevision = transport.interruptedTake.revision;
			const { clips: [take] } = await peer.request({ kind: 'clips', revision: capturedRevision, trackId: track.id, offset: 0 });
			assert.equal(take?.start, 36_000);
			await peer.request({ kind: 'save', revision: capturedRevision });
			const persisted = await readFile(file, 'utf8');
			for (const field of ['looping="1"', 'recordPunchInOut="1"', 'loopPoint1="0.25"', 'loopPoint2="0.5"']) {
				assert.ok(persisted.includes(field), `the saved Edit retains ${field}`);
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { force: true, recursive: true }); }
});
