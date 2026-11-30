/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { registerTracktionMidiAudition } from '../../../desktop/tracktion-midi-audition.ts';
import { tracktionMidiAuditionChannel } from '../../../src/soundscaper/tracktion-midi-audition-contract.ts';
import { waveData } from './wave_fixture.ts';

test('Tracktion renders an independent piano key from the same peer at different output rates', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'tracktion-piano-audition-'));
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await mkdir(output, { recursive: true });
		const peer = launchTracktionPeer({ executable, projectDirectory: join(root, 'edit'), exchangeDirectory,
			stateDirectory: join(root, 'state'), mode: 'create', sampleRate: 48_000 });
		try {
			const before = await peer.request({ kind: 'project', offset: 0 });
			const note = { kind: 'renderMidiAudition', waveform: 'sine', pitch: 57, bend: 12, left: 0, right: .5 } as const;
			for (const [index, sampleRate] of [48_000, 44_100, 48_000].entries()) {
				const asset = String(index + 1).repeat(32);
				await peer.request({ ...note, sampleRate, asset });
				const pcm = waveData(await readFile(join(output, asset + '.wav')));
				assert.equal(pcm.length, Math.round(sampleRate * .35) * 8);
				let rises = 0, previous = 0;
				for (let i = sampleRate * .05; i < sampleRate * .3; i++) {
					assert.equal(pcm.readFloatLE(i * 8), 0);
					const current = pcm.readFloatLE(i * 8 + 4);
					if (previous < 0 && current >= 0) rises++;
					previous = current;
				}
				assert.ok(Math.abs(rises - 110) <= 1, `expected 440 Hz, measured ${rises * 4} Hz`);
			}
			assert.deepEqual(await peer.request({ kind: 'project', offset: 0 }), before);
			await assert.rejects(peer.request({ ...note, sampleRate: 48_000, asset: '4'.repeat(32), left: -1 }), /out of range/u);
			assert.equal((await readdir(output)).length, 3);
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('desktop piano auditions reuse one owned peer and dispose it on document change', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'tracktion-piano-audition-ipc-'));
	let owner = {};
	let launches = 0;
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const audition = registerTracktionMidiAudition({ scratchRoot: root, async startPeer(launch) {
		launches++;
		return launchTracktionPeer({ ...launch, executable });
	} }, { documentFor: () => owner, handle: (channel, handler) => { handlers.set(channel, handler); } });
	const invoke = handlers.get(tracktionMidiAuditionChannel)!;
	try {
		await invoke(null, null);
		const settings = { waveform: 'triangle', pitch: 69, sampleRate: 48_000, bend: 0, left: 1, right: 1 } as const;
		const first = await invoke(null, settings);
		const repeat = await invoke(null, settings);
		assert.ok(first instanceof ArrayBuffer && repeat instanceof ArrayBuffer);
		assert.ok(waveData(Buffer.from(first)).some(byte => byte !== 0));
		assert.deepEqual(Buffer.from(first), Buffer.from(repeat));
		assert.equal(launches, 1);
		await assert.rejects(async () => await invoke(null, { ...settings, asset: 'unknown' }), /unsupported field/u);
		await audition.revokeOwner(owner);
		assert.deepEqual(await readdir(root), []);
		owner = {};
		await invoke(null, null);
		assert.equal(launches, 2);
	} finally {
		await audition.dispose();
		await rm(root, { recursive: true, force: true });
	}
});
