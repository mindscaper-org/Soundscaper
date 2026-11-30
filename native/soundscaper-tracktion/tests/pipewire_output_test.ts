/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import type { TracktionTransportObservation } from '../../../src/soundscaper/tracktion-project-contract.ts';
import { monitorPipeWireOutput, removePipeWireFixtureSink, restorePipeWireFixtureSink } from './pipewire_fixture.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

import './live_effect_peer_test.ts';
import './recording_missing_guide_peer_test.ts';
import './recording_modes_peer_test.ts';
import './short_loop_peer_test.ts';

test('Tracktion sustains PipeWire playback and can restart from the stopped playhead', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'build the Tracktion peer first');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-pipewire-playback-'));
	const exchangeDirectory = join(root, 'exchange');
	const options = { executable, exchangeDirectory, projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings') };
	const asset = 'a'.repeat(32);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture(8 * 48_000));
		const creator = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await creator.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track, 'the project has an audio track');
			await creator.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Sustained output', start: 0 });
			await creator.request({ kind: 'save', revision: 1 });
		} finally {
			await creator.close();
		}
		const peer = launchTracktionPeer({ ...options, mode: 'open' });
		const monitor = monitorPipeWireOutput();
		try {
			const { hosts } = await peer.request({ kind: 'audioHosts' });
			const host = hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host, 'the fixture exposes the PipeWire host');
			const status = () => peer.request({ kind: 'transportStatus' });
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: '', outputId: '',
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
			const preparing = performance.now();
			const prepared = await peer.request({ kind: 'prepareOutput' });
			const prepareMs = performance.now() - preparing;
			assert.ok(prepareMs < 180, `idle PipeWire output prepared in ${prepareMs.toFixed(1)} ms`);
			assert.equal(prepared.playing, false);
			assert.equal(prepared.frame, 0);
			await sleep(30);
			assert.equal(monitor.frameCount(), 0, 'preparing the graph did not emit project audio');
			for (const blockSize of [256, 512]) {
				await peer.request({ kind: 'setAudioSetup', hostId: host.id, inputId: '', outputId: '',
					inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize });
				await peer.request({ kind: 'prepareOutput' });
				await waitForTransport(status, (snapshot) => snapshot.ready);
				assert.equal((await peer.request({ kind: 'seek', frame: 0 })).frame, 0);
				assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
				await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame >= 24_000);
				const before = monitor.frameCount();
				// Cross the old four-second MIDI scan interval on a fresh route.
				await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame >= 216_000, 6_000);
				assert.ok(monitor.frameCount() - before > 153_600, `the ${blockSize}-frame stream carries sustained audio`);
				const stopped = await peer.request({ kind: 'stop' });
				assert.equal(stopped.playing, false);
				if (blockSize === 256) await verifyProjectMediaReadiness(peer, options.projectDirectory);
				await peer.request({ kind: 'prepareOutput' });
				await waitForTransport(status, (snapshot) => snapshot.ready);
				const beforeRestart = monitor.frameCount();
				assert.equal((await peer.request({ kind: 'play', frame: stopped.frame })).playing, true);
				await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame >= stopped.frame + 8_192);
				assert.ok(monitor.frameCount() - beforeRestart > 4_096, 'audio resumes from the stopped playhead');
				await peer.request({ kind: 'stop' });
			}
			await verifyPlaybackMediaAfterClipDeletion(peer, options.projectDirectory);
		} finally {
			await monitor.close();
			await peer.close();
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

async function verifyProjectMediaReadiness(peer: ReturnType<typeof launchTracktionPeer>, projectDirectory: string): Promise<void> {
	const media = join(projectDirectory, 'media');
	const [name] = await readdir(media);
	assert.ok(name);
	const file = join(media, name);
	const moved = `${file}.moved`;
	const status = () => peer.request({ kind: 'transportStatus' });
	const project = await peer.request({ kind: 'project', offset: 0 });
	const [track] = project.tracks;
	assert.ok(track);
	const { id: trackId } = track;
	const { gainDb, pan, solo } = await peer.request({ kind: 'trackMix', revision: project.revision, trackId });
	await peer.request({ kind: 'setTrackMix', revision: project.revision, trackId, gainDb, pan, solo, muted: true });
	await rename(file, moved);
	assert.equal((await status()).ready, false, 'readiness notices a missing source after a mix edit');
	const { ready: _ready, ...stopped } = await status();
	assert.deepEqual(await peer.request({ kind: 'transportObservation' }), stopped);
	await symlink(moved, file);
	assert.equal((await status()).ready, false, 'readiness refuses a symlink in place of the cached source');
	assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, false);
	await unlink(file);
	await rename(moved, file);
	await waitForTransport(status, (snapshot) => snapshot.ready);
	await peer.request({ kind: 'undo', revision: project.revision + 1 });

	const movedMedia = `${media}.moved`;
	await rename(media, movedMedia);
	await symlink(movedMedia, media, 'dir');
	assert.equal((await status()).ready, false, 'readiness refuses a substituted project media directory');
	await unlink(media);
	await rename(movedMedia, media);
	await waitForTransport(status, (snapshot) => snapshot.ready);
	await peer.request({ kind: 'redo', revision: project.revision + 2 });
	assert.equal((await status()).ready, true, 'mix redo keeps the restored media ready');
	await peer.request({ kind: 'undo', revision: project.revision + 3 });
}

async function verifyPlaybackMediaAfterClipDeletion(peer: ReturnType<typeof launchTracktionPeer>, projectDirectory: string): Promise<void> {
	const [name] = await readdir(join(projectDirectory, 'media'));
	assert.ok(name);
	const file = join(projectDirectory, 'media', name);
	const moved = `${file}.moved`;
	const status = () => peer.request({ kind: 'transportStatus' });
	const { revision, tracks: [track] } = await peer.request({ kind: 'project', offset: 0 });
	assert.ok(track);
	const { clips } = await peer.request({ kind: 'clips', revision, trackId: track.id, offset: 0 });
	assert.ok(clips[0]);
	await peer.request({ kind: 'deleteClip', revision, clipId: clips[0].id });
	await rename(file, moved);
	assert.equal((await status()).ready, true, 'deleting the last clip removes its source from readiness');
	await peer.request({ kind: 'undo', revision: revision + 1 });
	assert.equal((await status()).ready, false, 'undo needs the deleted clip source again');
	await rename(moved, file);
	await waitForTransport(status, (snapshot) => snapshot.ready);
}

test('Tracktion restores PipeWire audio after undoing a deletion with temporarily missing media', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'build the Tracktion peer first');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-pipewire-restored-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const stateDirectory = join(root, 'settings');
	const asset = 'a'.repeat(32);
	const source = wavFixture(8 * 48_000);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), source);
		const peer = launchTracktionPeer({ executable, exchangeDirectory, projectDirectory, stateDirectory, mode: 'create', sampleRate: 48_000 });
		const monitor = monitorPipeWireOutput();
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await peer.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Restored output', start: 0 });
			const { hosts } = await peer.request({ kind: 'audioHosts' });
			const host = hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const output = outputs.find(({ name }) => name === 'tracktion.test.speakers');
			assert.ok(output);
			await peer.request({ kind: 'setAudioSetup', hostId: host.id, inputId: '', outputId: output.id,
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
			await peer.request({ kind: 'prepareOutput' });
			const status = () => peer.request({ kind: 'transportStatus' });
			await waitForTransport(status, (snapshot) => snapshot.ready);
			const playAndHear = async (frame: number, label: string): Promise<number> => {
				const before = monitor.frameCount();
				assert.equal((await peer.request({ kind: 'play', frame })).playing, true);
				await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame >= frame + 12_000);
				const heard = monitor.frameCount() - before;
				assert.ok(heard > 8_192, `${label}: received ${heard} frames of the reference PCM`);
				return (await peer.request({ kind: 'stop' })).frame;
			};
			const stopped = await playAndHear(0, 'before deletion');
			const { clips } = await peer.request({ kind: 'clips', revision: 1, trackId: track.id, offset: 0 });
			assert.ok(clips[0]);
			await peer.request({ kind: 'deleteClip', revision: 1, clipId: clips[0].id });
			const media = join(projectDirectory, 'media');
			const [owned] = await readdir(media);
			assert.ok(owned);
			const file = join(media, owned);
			const moved = join(root, 'awaiting-media.wav');
			await rename(file, moved);
			await peer.request({ kind: 'undo', revision: 2 });
			await rename(moved, file);
			assert.deepEqual(await readFile(file), source);
			assert.deepEqual((await peer.request({ kind: 'clips', revision: 3, trackId: track.id, offset: 0 })).clips, clips);
			const resumed = await playAndHear(stopped, 'after restoring the WAV');
			await playAndHear(resumed, 'on a second Play');
		} finally {
			await monitor.close();
			await peer.close();
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

const derivedClipCases = [['built-in clip effects', false], ['a single reversed clip', true]] as const;
for (const [description, reversed] of derivedClipCases) test(`Tracktion plays ${description} from a fresh Edit and after WAV export`, {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'build the Tracktion peer first');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-pipewire-clip-effects-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const edit = join(projectDirectory, 'project.tracktionedit');
	const launch = { executable, exchangeDirectory, projectDirectory, stateDirectory: join(root, 'settings') };
	const asset = 'a'.repeat(32);
	const output = 'b'.repeat(32);
	const wave = wavFixture(48_000);
	if (reversed) wave.fill(0, 44, 44 + 24_000 * 4);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await mkdir(join(exchangeDirectory, 'output'));
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wave);
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [track] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await created.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Source', start: 0 });
			await created.request({ kind: 'save', revision: 1 });
		} finally { await created.close(); }
		const original = await readFile(edit, 'utf8');
		const authored = reversed
			? original.replace('<AUDIOCLIP ', '<AUDIOCLIP isReversed="1" ')
			: original.replace('</AUDIOCLIP>', '<EFFECTS><EFFECT type="invert"/></EFFECTS></AUDIOCLIP>');
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		const monitor = reversed ? monitorPipeWireOutput() : monitorPipeWireOutput(-0.125, 0.0625);
		const attachedBy = performance.now() + 3_000;
		while (monitor.receivedFrames() < 65_536 && performance.now() < attachedBy) await sleep(20);
		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.ok(monitor.receivedFrames() >= 65_536, 'the PipeWire monitor is clocked before the Edit opens');
			const { hosts } = await peer.request({ kind: 'audioHosts' });
			const host = hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const sink = outputs.find(({ name }) => name === 'tracktion.test.speakers');
			assert.ok(sink);
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: '', outputId: sink.id,
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
			const status = () => peer.request({ kind: 'transportStatus' });
			const play = async (label: string) => {
				await peer.request({ kind: 'prepareOutput' });
				await waitForTransport(status, (snapshot) => snapshot.ready, 5_000);
				const before = monitor.frameCount();
				assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
				if (reversed) {
					await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame >= 12_000);
					assert.ok(monitor.frameCount() - before > 8_000, `${label}: audio from the end of the source plays first`);
				}
				await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame >= 50_000);
				const heard = monitor.frameCount() - before;
				const audible = reversed ? 24_000 : 48_000;
				const minimumAudible = reversed ? 20_000 : 40_000;
				assert.ok(heard > minimumAudible, `${label}: the sink received ${heard} of the clip's ${audible} audible frames`);
				await peer.request({ kind: 'stop' });
			};
			await play('first Play');
			const media = join(projectDirectory, 'media');
			const [name] = await readdir(media);
			assert.ok(name);
			const owned = join(media, name);
			const moved = `${owned}.moved`;
			await rename(owned, moved);
			await symlink(moved, owned);
			assert.equal((await status()).ready, false, 'a cached derived output cannot replace an owned source');
			await unlink(owned);
			await rename(moved, owned);
			await peer.request({ kind: 'render', revision: 0, asset: output });
			await play('Play after WAV export');
		} finally {
			await monitor.close();
			await peer.close();
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});

test('Tracktion records a separate take without dropping the opening of a cold effect guide', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-pipewire-record-guide-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const media = join(projectDirectory, 'media');
	const launch = { executable, exchangeDirectory, projectDirectory, stateDirectory: join(root, 'settings') };
	const asset = 'a'.repeat(32);
	try {
		await mkdir(join(exchangeDirectory, 'input'), { recursive: true });
		await writeFile(join(exchangeDirectory, 'input', `${asset}.wav`), wavFixture(48_000));
		const created = launchTracktionPeer({ ...launch, mode: 'create', sampleRate: 48_000 });
		try {
			const [guide] = (await created.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(guide);
			await created.request({ kind: 'importFile', revision: 0, trackId: guide.id, asset, name: 'Guide', start: 0 });
			await created.request({ kind: 'addTrack', revision: 1, name: 'Take target' });
			await created.request({ kind: 'save', revision: 2 });
		} finally { await created.close(); }
		const edit = join(projectDirectory, 'project.tracktionedit');
		const original = await readFile(edit, 'utf8');
		const authored = original.replace('</AUDIOCLIP>', '<EFFECTS><EFFECT type="invert"/></EFFECTS></AUDIOCLIP>');
		assert.notEqual(authored, original);
		await writeFile(edit, authored);
		const monitor = monitorPipeWireOutput(-0.125, 0.0625);
		const clockBy = performance.now() + 3_000;
		while (monitor.receivedFrames() < 65_536 && performance.now() < clockBy) await sleep(20);
		const peer = launchTracktionPeer({ ...launch, mode: 'open' });
		try {
			assert.ok(monitor.receivedFrames() >= 65_536, 'the monitor is clocked before the Edit opens');
			const { revision, tracks: [, take] } = await peer.request({ kind: 'project', offset: 0 });
			assert.ok(take);
			const host = (await peer.request({ kind: 'audioHosts' })).hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const { inputs, outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const input = inputs.find(({ name }) => name === 'tracktion.test.microphone');
			const output = outputs.find(({ name }) => name === 'tracktion.test.speakers');
			assert.ok(input && output);
			await peer.request({ kind: 'useAudioProfile', hostId: host.id, inputId: input.id, outputId: output.id,
				inputChannel: 0, outputChannel: 0, sampleRate: 48_000, blockSize: 256 });
			const start = { kind: 'startRecording', revision, trackId: take.id, frame: 0 } as const;
			const before = monitor.frameCount();
			const pending = await peer.request(start);
			assert.equal(pending.recording, false, 'the first cold attempt waits for the effect to render');
			assert.equal(pending.frame, 0);
			assert.equal((await readdir(media)).length, 1, 'the pending recording has no take file');
			await waitForTransport(() => peer.request(start), (status) => status.recording);
			await waitForTransport(() => peer.request({ kind: 'transportObservation' }), (status) => status.recording && status.frame >= 50_000);
			const outcome = await peer.request({ kind: 'finishRecording', revision, discard: false });
			assert.ok(outcome.itemId);
			assert.equal((await readdir(media)).length, 2, 'Record and Stop publish exactly one take');
			const heard = monitor.frameCount() - before;
			assert.ok(heard > 40_000, `the take heard ${heard} of the guide's 48,000 inverted frames`);
		} finally {
			await monitor.close();
			await peer.close();
		}
	} finally { await rm(root, { recursive: true, force: true }); }
});

void test('Tracktion records from the default microphone with no speakers or saved audio setup', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-default-input-'));
	const exchangeDirectory = join(root, 'exchange');
	const projectDirectory = join(root, 'project');
	const options = { executable, exchangeDirectory, projectDirectory, stateDirectory: join(root, 'settings') };
	await mkdir(join(exchangeDirectory, 'output'), { recursive: true });
	const peer = launchTracktionPeer({ ...options, mode: 'create', sampleRate: 48_000 });
	let sinkRemoved = false;
	try {
		const inventory = await peer.request({ kind: 'audioHosts' });
		assert.equal(inventory.selected, null);
		const host = inventory.hosts.find(({ name }) => name === 'PipeWire');
		assert.ok(host);
		const { inputs, outputs } = await peer.request({ kind: 'audioDevices', hostId: host.id });
		assert.ok(inputs.some(({ name }) => name === 'tracktion.test.microphone'));
		const speaker = outputs.find(({ name }) => name === 'tracktion.test.speakers');
		assert.ok(speaker);
		const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
		assert.ok(track);

		removePipeWireFixtureSink();
		sinkRemoved = true;
		assert.deepEqual((await peer.request({ kind: 'audioDevices', hostId: host.id })).outputs, []);
		const started = await peer.request({ kind: 'startRecording', revision: 0, trackId: track.id, frame: 0 });
		assert.equal(started.recording, true);
		assert.equal(started.ready, false);
		assert.equal(started.outputInterrupted, undefined, 'there is no previously selected output to disconnect');
		await waitForTransport(() => peer.request({ kind: 'transportObservation' }),
			(snapshot) => snapshot.recording && snapshot.frame >= 8192);
		const take = await peer.request({ kind: 'finishRecording', revision: 0, discard: false });
		assert.ok(take.itemId);
		assert.equal((await peer.request({ kind: 'audioHosts' })).selected, null);
		const asset = 'c'.repeat(32);
		await peer.request({ kind: 'render', revision: take.revision, asset, start: 1024, end: 5120 });
		const audio = waveData(await readFile(join(exchangeDirectory, 'output', `${asset}.wav`)));
		assert.ok(audibleFrames(audio) > 2048, 'the standalone take contains real microphone audio');
		await peer.request({ kind: 'save', revision: take.revision });

		restorePipeWireFixtureSink();
		sinkRemoved = false;
		await waitForOutput(peer, host.id, speaker.id);
		await peer.request({ kind: 'prepareOutput' });
		await waitForTransport(() => peer.request({ kind: 'transportStatus' }), (snapshot) => snapshot.ready);
		await peer.close();
		const reopened = launchTracktionPeer({ ...options, mode: 'open' });
		try {
			const project = await reopened.request({ kind: 'project', offset: 0 });
			const [saved] = (await reopened.request({ kind: 'clips', revision: project.revision, trackId: track.id, offset: 0 })).clips;
			assert.equal(saved?.id, take.itemId);
		} finally {
			await reopened.close();
		}
	} finally {
		if (sinkRemoved) restorePipeWireFixtureSink();
		await peer.close();
		await rm(root, { recursive: true, force: true });
	}
});

test('Tracktion keeps capture and playback independent when the named PipeWire sink disappears', {
	skip: process.platform !== 'linux' || process.env.SOUNDSCAPER_TRACKTION_TEST_PIPEWIRE_OUTPUT !== '1',
}, async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable, 'build the Tracktion peer first');
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-pipewire-output-'));
	try {
		const exchangeDirectory = join(root, 'exchange');
		await mkdir(join(exchangeDirectory, 'output'), { recursive: true });
		const peer = launchTracktionPeer({
			executable, mode: 'create', sampleRate: 48_000, exchangeDirectory,
			projectDirectory: join(root, 'project'), stateDirectory: join(root, 'settings'),
		});
		try {
			const status = () => peer.request({ kind: 'transportStatus' });
			const { hosts } = await peer.request({ kind: 'audioHosts' });
			const host = hosts.find(({ name }) => name === 'PipeWire');
			assert.ok(host);
			const devices = await peer.request({ kind: 'audioDevices', hostId: host.id });
			const output = devices.outputs.find(({ name }) => name === 'tracktion.test.speakers');
			const input = devices.inputs.find(({ name }) => name === 'tracktion.test.microphone');
			assert.ok(output && input);
			const setup = { hostId: host.id, inputId: input.id, outputId: output.id, inputChannel: 0,
				outputChannel: 0, sampleRate: 48_000, blockSize: 256 };
			const applied = await peer.request({ kind: 'setAudioSetup', ...setup });
			const track = (await peer.request({ kind: 'project', offset: 0 })).tracks[0];
			assert.ok(track);
			assert.equal((await peer.request({ kind: 'startRecording', revision: 0, trackId: track.id, frame: 0 })).recording, true);
			const beforeLoss = await waitForTransport(status, (snapshot) => snapshot.recording && snapshot.frame > 4096);
			removePipeWireFixtureSink();
			const duringLoss = await waitForTransport(status, (snapshot) => snapshot.outputInterrupted === true
				&& snapshot.frame > beforeLoss.frame + 4096);
			assert.equal(duringLoss.recording, true);
			assert.equal(duringLoss.ready, false);
			const take = await peer.request({ kind: 'finishRecording', revision: 0, discard: false });
			assert.ok(take.itemId, 'finishing after sink loss still publishes real input');
			assert.equal((await peer.request({ kind: 'clips', revision: 1, trackId: track.id, offset: 0 })).clips[0]?.id, take.itemId);
			const asset = 'a'.repeat(32);
			await peer.request({ kind: 'render', revision: 1, asset, start: beforeLoss.frame + 2048, end: beforeLoss.frame + 4096 });
			const samples = waveData(await readFile(join(exchangeDirectory, 'output', `${asset}.wav`)));
			assert.ok(audibleFrames(samples) > 1024, 'the take contains microphone audio captured after sink loss');
			await assert.rejects(peer.request({ kind: 'prepareOutput' }), /unavailable/u);
			assert.deepEqual((await peer.request({ kind: 'audioHosts' })).selected, applied);

			restorePipeWireFixtureSink();
			await waitForOutput(peer, host.id, output.id);
			await peer.request({ kind: 'prepareOutput' });
			await waitForTransport(status, (snapshot) => snapshot.ready && !snapshot.outputInterrupted);
			assert.equal((await peer.request({ kind: 'seek', frame: 0 })).frame, 0);
			assert.equal((await peer.request({ kind: 'play', frame: 0 })).playing, true);
			const heard = await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame > 2048 && snapshot.frame < 8192);
			removePipeWireFixtureSink();
			const stopped = await waitForTransport(status, (snapshot) => snapshot.outputInterrupted === true && !snapshot.playing);
			assert.equal(stopped.ready, false);
			const { ready: _ready, ...observation } = stopped;
			assert.deepEqual(await peer.request({ kind: 'transportObservation' }), observation);
			assert.ok(stopped.frame >= heard.frame, `playback stopped at ${stopped.frame} after frame ${heard.frame}`);
			await sleep(100);
			assert.deepEqual(await status(), stopped, 'the playhead stays put while output is unavailable');
			await assert.rejects(peer.request({ kind: 'prepareOutput' }), /unavailable/u);
			assert.deepEqual((await peer.request({ kind: 'audioHosts' })).selected, applied);

			restorePipeWireFixtureSink();
			await waitForOutput(peer, host.id, output.id);
			await peer.request({ kind: 'prepareOutput' });
			const rebound = await waitForTransport(status, (snapshot) => snapshot.ready && !snapshot.outputInterrupted);
			assert.equal(rebound.frame, stopped.frame);
			await peer.request({ kind: 'play', frame: rebound.frame });
			await waitForTransport(status, (snapshot) => snapshot.playing && snapshot.frame > rebound.frame + 2048);
			await peer.request({ kind: 'stop' });
			const secondInput = devices.inputs.find(({ name }) => name === 'tracktion.test.recovery-microphone');
			assert.ok(secondInput);
			const secondSetup = await peer.request({ kind: 'setAudioSetup', ...setup, inputId: secondInput.id });
			removePipeWireFixtureSink();
			const start = 24_000;
			const inputOnly = await peer.request({ kind: 'startRecording', revision: 1, trackId: track.id, frame: start });
			assert.equal(inputOnly.recording, true);
			assert.equal(inputOnly.ready, false);
			await waitForTransport(status, (snapshot) => snapshot.recording && snapshot.frame > start + 4096);
			const inputOnlyTake = await peer.request({ kind: 'finishRecording', revision: 1, discard: false });
			assert.ok(inputOnlyTake.itemId);
			const inputOnlyAsset = 'b'.repeat(32);
			await peer.request({ kind: 'render', revision: 2, asset: inputOnlyAsset, start, end: start + 4096 });
			const inputOnlySamples = waveData(await readFile(join(exchangeDirectory, 'output', `${inputOnlyAsset}.wav`)));
			assert.ok(audibleFrames(inputOnlySamples) > 2048, 'the input-only take contains audio');
			assert.deepEqual((await peer.request({ kind: 'audioHosts' })).selected, secondSetup);
			await assert.rejects(peer.request({ kind: 'prepareOutput' }), /unavailable/u);
		} finally {
			await peer.close();
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

function audibleFrames(samples: Buffer): number {
	let frames = 0;
	for (let offset = 0; offset + 4 <= samples.length; offset += 4)
		if (Math.abs(samples.readInt16LE(offset)) > 1024) frames += 1;
	return frames;
}

async function waitForTransport<View extends TracktionTransportObservation>(
	read: () => Promise<View>,
	accept: (view: View) => boolean,
	timeout = 3_000,
): Promise<View> {
	const deadline = performance.now() + timeout;
	let view = await read();
	while (!accept(view) && performance.now() < deadline) {
		await sleep(20);
		view = await read();
	}
	assert.ok(accept(view), JSON.stringify(view));
	return view;
}

async function waitForOutput(peer: ReturnType<typeof launchTracktionPeer>, hostId: string, outputId: string): Promise<void> {
	const deadline = performance.now() + 3000;
	do {
		const { outputs } = await peer.request({ kind: 'audioDevices', hostId });
		if (outputs.some(({ id }) => id === outputId)) return;
		await sleep(40);
	} while (performance.now() < deadline);
	assert.fail('the named PipeWire fixture sink did not return');
}
