/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { readTracktionEffectState } from '../../../desktop/tracktion-effect-state-files.ts';
import { createTracktionOfflineRender } from '../../../desktop/tracktion-offline-effects.ts';
import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { readTracktionProjectRequest } from '../../../desktop/tracktion-project-request.ts';
import { registerTracktionSnapshotRenderIpc, tracktionRenderArchiveChannels, tracktionRenderFileChannels } from '../../../desktop/tracktion-snapshot-render.ts';
import { createMidiClip, createMidiTrack } from '../../../src/common/editor/midi-factory.ts';
import { createProjectStore } from '../../../src/common/editor/storage.js';
import { inspectWavBlobPcm } from '../../../src/common/editor/wav-import.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { createTracktionAudioMixRenderer, createTracktionAudioMixStream } from '../../../src/soundscaper/tracktion-editor-render.ts';
import { buildLegacyTracktionEdit } from '../../../src/soundscaper/tracktion-legacy-edit.ts';
import { tracktionSavedPluginStatePath } from '../../../src/soundscaper/tracktion-saved-plugin-projection.ts';
import { legacySoundscaperArchive } from './legacy_project_fixture.ts';
import { tracktionSavedPluginProject } from './saved_effect_fixture.ts';
import { waveData, wavFixture } from './wave_fixture.ts';

void test('desktop Tracktion render requests require either both bounds or neither', () => {
	const mix = { kind: 'render', revision: 2, sessionId: '1'.repeat(32) } as const;
	const range = { ...mix, start: 4, end: 8 };
	assert.deepEqual(readTracktionProjectRequest(mix), mix);
	assert.deepEqual(readTracktionProjectRequest(range), range);
	assert.throws(() => readTracktionProjectRequest({ ...mix, start: 4 }), /end/u);
	assert.throws(() => readTracktionProjectRequest({ ...mix, end: 8 }), /start/u);
	assert.throws(() => readTracktionProjectRequest({ ...mix, start: 4, end: 4 }), /empty/u);
});

void test('desktop MIDI-only mixes return the same PCM buffered and streamed without staging source audio', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'tracktion-inline-midi-render-'));
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
	const owner = {};
	const { begin, write, finish, abort } = tracktionRenderArchiveChannels;
	const bound = (channel: string) => async (request: unknown) => {
		const handler = handlers.get(channel);
		assert.ok(handler);
		return await handler(null, request);
	};
	const service = registerTracktionSnapshotRenderIpc({ scratchRoot: root, async startPeer(location) {
		assert.deepEqual(await readdir(join(location.projectDirectory, 'media')), []);
		assert.equal(location.allowSavedEffectState, false);
		return launchTracktionPeer({ ...location, executable });
	} }, { handle: (channel, handler) => { handlers.set(channel, handler); }, documentFor: () => owner });
	const existing = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperTracktion');
	Object.defineProperty(globalThis, 'soundscaperTracktion', { configurable: true, value: {
		beginRenderArchive: bound(begin), writeRenderArchive: bound(write), finishRenderArchive: bound(finish), abortRenderArchive: bound(abort),
		readRenderFile: bound(tracktionRenderFileChannels.read), releaseRenderFile: bound(tracktionRenderFileChannels.release),
	} });
	const frames = 16_800;
	try {
		const clip = createMidiClip({ id: 'clip', sourceId: 'score', durationFrames: frames,
			notes: [{ id: 'note', pitch: 69, channel: 0, startFrame: 0, durationFrames: frames, velocity: 100 }],
			interchange: { tempos: [], signatures: [], events: [{ frame: 0, status: 0xb0, data: [10, 127] }] },
		});
		const project = createSoundscaperProject({ sampleRate: 48_000, masterChannels: 2, clips: [clip],
			sources: [{ id: clip.sourceId, sampleRate: 48_000, channelCount: 2, frameCount: frames }],
			tracks: [createMidiTrack({ id: 'instrument', instrument: 'sine', clipIds: [clip.id] }, 48_000)],
		});
		const range = { startFrame: 0, endFrame: frames, outputFrames: frames };
		const signal = new AbortController().signal;
		const buffered = await createTracktionAudioMixRenderer(store)(project, range, signal);
		assert.ok(buffered);
		assert.equal(buffered.channels.length, 2);
		assert.equal(buffered.channels[0]?.length, frames);
		assert.ok(buffered.channels[0]?.every(sample => sample === 0));
		assert.ok(buffered.channels[1]?.some(sample => sample > .05));
		const stream = await createTracktionAudioMixStream(store)({ project, range, signal, preferStreaming: true });
		assert.ok(stream);
		try {
			let offset = 0;
			for await (const channels of stream.chunks) {
				assert.equal(channels.length, 2);
				for (const [index, channel] of channels.entries()) {
					assert.deepEqual(channel, buffered.channels[index]?.subarray(offset, offset + channel.length));
				}
				offset += channels[0]!.length;
			}
			assert.equal(offset, frames);
		} finally { await stream.dispose(); }
		assert.deepEqual(await readdir(root), []);
	} finally {
		if (existing) Object.defineProperty(globalThis, 'soundscaperTracktion', existing);
		else Reflect.deleteProperty(globalThis, 'soundscaperTracktion');
		await Promise.all([service.dispose(), store.close()]);
		await rm(root, { recursive: true, force: true });
	}
});

void test('Tracktion maps a trimmed source through a fractional warp on a cold seek and input crop', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000;
	const source = { id: 'source', sampleRate, frameCount: 24_000, channelCount: 2 };
	const start = 2_048;
	const duration = 20_000;
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: source.id, timelineStartFrame: start, durationFrames: duration,
			sourceStartFrame: 317, sourceDurationFrames: duration, warpMap: { feature: 'audio-warp', points: [
				{ outer: 0, source: 317, mode: 'forward' },
				{ outer: 5_000, source: { num: 17_641, den: 2 }, mode: 'forward' },
				{ outer: duration, source: 20_317, mode: 'forward' },
			] },
		}],
	});
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-warp-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		const wave = wavFixture(source.frameCount);
		// A ramp exposes wrong sub-frame coordinates without requiring aliased
		// energy to survive a compressed segment.
		const level = (frame: number) => (frame - 12_000) * 2;
		for (let frame = 0; frame < source.frameCount; frame++) {
			wave.writeInt16LE(level(frame), 44 + frame * 4);
			wave.writeInt16LE(-level(frame) / 2, 46 + frame * 4);
		}
		await Promise.all([writeFile(join(projectDirectory, item.path), wave), writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory, stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const from = start + 3_449;
			const cutoff = start + 12_797;
			const end = start + duration;
			const asset = 'a'.repeat(32);
			await peer.request({ kind: 'renderPcm', revision: 0, start: from, end, asset,
				clipInput: { end: cutoff, isolateStart: true } });
			const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
			assert.equal(pcm.length, (end - from) * 8);
			for (let frame = from; frame < cutoff; frame++) {
				const t = frame - start;
				const position = t < 5_000 ? 317 + t * (8_820.5 - 317) / 5_000 : 8_820.5 + (t - 5_000) * (20_317 - 8_820.5) / 15_000;
				const sample = Math.floor(position);
				const expected = (level(sample) + (level(sample + 1) - level(sample)) * (position - sample)) / 32_768;
				assert.ok(Math.abs(pcm.readFloatLE((frame - from) * 8) - expected) < 1e-6, `left at ${frame}`);
				assert.ok(Math.abs(pcm.readFloatLE((frame - from) * 8 + 4) + expected / 2) < 1e-6, `right at ${frame}`);
			}
			assert.deepEqual(pcm.subarray((cutoff - from) * 8), Buffer.alloc((end - cutoff) * 8));
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }
});

void test('Tracktion preserves intersecting crossfades and mixes contained clips at full level', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const sampleRate = 48_000;
	const source = { id: 'tone', sampleRate, frameCount: 13_000, channelCount: 2 };
	const placements = [
		{ id: 'first', start: 0, duration: 12_000, inLength: 0, outLength: 8_000, inShape: 1, outShape: .625 },
		{ id: 'middle', start: 4_000, duration: 12_000, inLength: 8_000, outLength: 6_000, inShape: 2, outShape: 1 },
		{ id: 'last', start: 10_000, duration: 12_000, inLength: 6_000, outLength: 0, inShape: 1, outShape: 1 },
		{ id: 'contained', start: 6_000, duration: 1_000, inLength: 0, outLength: 0, inShape: 1, outShape: 1 },
	];
	const project = createSoundscaperProject({ sampleRate, sources: [source],
		tracks: [{ id: 'track', type: 'audio', clipIds: placements.map(({ id }) => id) }],
		clips: placements.map(({ id, start, duration, inShape, outShape }) => ({
			id, sourceId: source.id, timelineStartFrame: start, durationFrames: duration,
			sourceStartFrame: 173, sourceDurationFrames: duration, fadeInShape: inShape, fadeOutShape: outShape,
			fadeOutFrames: id === 'first' ? 500 : 0,
		})),
	});
	const { edit, media } = buildLegacyTracktionEdit(project);
	const item = media.get(source.id);
	assert.ok(item);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-crossfade-'));
	const projectDirectory = join(root, 'project');
	const exchangeDirectory = join(root, 'exchange');
	const output = join(exchangeDirectory, 'output');
	try {
		await Promise.all([mkdir(join(projectDirectory, 'media'), { recursive: true }), mkdir(output, { recursive: true })]);
		await Promise.all([writeFile(join(projectDirectory, item.path), wavFixture(source.frameCount)),
			writeFile(join(projectDirectory, 'project.tracktionedit'), edit)]);
		const peer = launchTracktionPeer({ executable, projectDirectory, exchangeDirectory,
			stateDirectory: join(root, 'state'), mode: 'open' });
		try {
			const full = await render('a', 0, 22_000);
			const cut = await render('b', 8_500, 18_000, 13_000);
			for (const frame of [0, 4_000, 6_403, 8_501, 10_003, 11_997, 12_103, 12_999, 13_003, 16_003, 21_999]) {
				const gain = placements.reduce((sum, { start, duration, inLength, outLength, inShape, outShape }) => {
					const local = frame - start;
					if (local < 0 || local >= duration) return sum;
					const curve = (position: number, length: number, exponent: number) => position >= length ? 1
						: Math.sin(Math.PI / 2 * position / length) ** exponent;
					return sum + curve(local, inLength, inShape) * curve(duration - local, outLength, outShape);
				}, 0);
				assertSample(full, frame, gain);
				if (frame >= 8_500 && frame < 18_000) assertSample(cut, frame - 8_500, frame < 13_000 ? gain : 0);
			}
			assert.deepEqual(cut.subarray((13_000 - 8_500) * 8), Buffer.alloc(5_000 * 8));

			async function render(prefix: string, start: number, end: number, inputEnd?: number) {
				const asset = prefix.repeat(32);
				await peer.request({ kind: 'renderPcm', revision: 0, start, end, asset,
					...(inputEnd !== undefined && { clipInput: { end: inputEnd, isolateStart: true } }) });
				const pcm = waveData(await readFile(join(output, `${asset}.wav`)));
				assert.equal(pcm.length, (end - start) * 8);
				return pcm;
			}
		} finally { await peer.close(); }
	} finally { await rm(root, { recursive: true, force: true }); }

	function assertSample(pcm: Buffer, frame: number, gain: number) {
		assert.ok(Math.abs(pcm.readFloatLE(frame * 8) - .125 * gain) < 1e-6, `left at ${frame}: ${pcm.readFloatLE(frame * 8)}`);
		assert.ok(Math.abs(pcm.readFloatLE(frame * 8 + 4) + .0625 * gain) < 1e-6, `right at ${frame}: ${pcm.readFloatLE(frame * 8 + 4)}`);
	}
});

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

void test('Tracktion renders pitch-preserving playback at the rounded length with both stereo channels', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-speed-render-'));
	const exchange = join(root, 'exchange');
	const sampleRate = 48_000;
	const end = 48_003;
	const asset = 'a'.repeat(32);
	try {
		await mkdir(join(exchange, 'input'), { recursive: true });
		await mkdir(join(exchange, 'output'));
		const wave = wavFixture(end);
		for (let frame = 0; frame < end; ++frame) {
			const sample = Math.round(12_000 * Math.sin(2 * Math.PI * 440 * frame / sampleRate));
			wave.writeInt16LE(sample, 44 + frame * 4);
			wave.writeInt16LE(-sample, 46 + frame * 4);
		}
		await writeFile(join(exchange, 'input', `${asset}.wav`), wave);
		const peer = launchTracktionPeer({ executable, exchangeDirectory: exchange, projectDirectory: join(root, 'project'),
			stateDirectory: join(root, 'state'), mode: 'create', sampleRate });
		try {
			const [track] = (await peer.request({ kind: 'project', offset: 0 })).tracks;
			assert.ok(track);
			await peer.request({ kind: 'importFile', revision: 0, trackId: track.id, asset, name: 'Opposite stereo tone', start: 0 });
			const command = { kind: 'renderPcm', revision: 1, start: 0, end, asset } as const;
			for (const [playbackRate, outputAsset] of [[0.5, 'b'], [1, 'c'], [1.37, 'f'], [2, 'd']] as const) {
				const name = outputAsset.repeat(32);
				await peer.request({ ...command, asset: name, playbackRate });
				const pcm = waveData(await readFile(join(exchange, 'output', `${name}.wav`)));
				const frames = Math.round(end / playbackRate);
				assert.equal(pcm.length, frames * 8);
				const from = Math.floor(frames / 4);
				const to = from + 12_000;
				let peak = 0, crossings = 0;
				for (let frame = from; frame < to; ++frame) {
					const left = pcm.readFloatLE(frame * 8);
					const right = pcm.readFloatLE(frame * 8 + 4);
					assert.ok(Math.abs(left + right) < .001, `stereo polarity at ${frame}, playback rate ${playbackRate}`);
					peak = Math.max(peak, Math.abs(left));
					if (left > 0 && pcm.readFloatLE((frame - 1) * 8) <= 0) crossings++;
				}
				assert.ok(peak > .2);
				assert.ok(Math.abs(crossings * 4 - 440) <= 8, `pitch at playback rate ${playbackRate}: ${crossings * 4} Hz`);
			}
			await assert.rejects(peer.request({ ...command, playbackRate: 0.49 }), /playback rate/u);
			await assert.rejects(peer.request({ ...command, start: 1, playbackRate: 1.37 }), /playback rate or range/u);
			await assert.rejects(peer.request({ ...command, end: 4 * 1024 * 1024 + 1, playbackRate: 0.5 }), /exceeds 64 MiB/u);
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
		const request = { maximumBytes: bytes.byteLength, start: 0, end: 128, playbackRate: 2 };
		await assert.rejects(invoke(tracktionRenderArchiveChannels.begin, { ...request, start: 1 }), /playback rate or range/u);
		await assert.rejects(invoke(tracktionRenderArchiveChannels.begin, { ...request, stream: true }), /playback rate or range/u);
		await assert.rejects(invoke(tracktionRenderArchiveChannels.begin,
			{ ...request, clipInput: { end: 64, isolateStart: false } }), /playback rate or range/u);
		const { writeId } = await invoke(tracktionRenderArchiveChannels.begin,
			request) as { writeId: string };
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

void test('the desktop mix renderer restores a saved rack effect in buffered and streamed Tracktion exports', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'soundscaper-tracktion-saved-effect-'));
	const { project, store, bytes, identity, stateBody } = await tracktionSavedPluginProject();
	const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
	const owner = {};
	const { begin, write, finish, abort } = tracktionRenderArchiveChannels;
	const bound = (channel: string) => async (request: unknown) => {
		const handler = handlers.get(channel);
		assert.ok(handler);
		return await handler(null, request);
	};
	let closes = 0;
	let corrupt = false;
	const service = registerTracktionSnapshotRenderIpc({
		scratchRoot: root,
		async startPeer(location) {
			assert.equal(location.allowSavedEffectState, true);
			const { projectDirectory } = location;
			if (corrupt) await writeFile(join(projectDirectory, tracktionSavedPluginStatePath(stateBody.sha256)), Uint8Array.of(8));
			return launchTracktionPeer({ ...location, executable }, () => createTracktionOfflineRender({
				async openStereo(key, rate, maximumFrames, restored) {
					assert.deepEqual(key, { format: identity.format, stableId: identity.stablePluginId, sha256: identity.binarySha256 });
					assert.equal(rate, 48_000);
					assert.equal(maximumFrames, 128);
					assert.deepEqual(restored, bytes);
					return {
						latencyFrames: 0,
						async process(input, output) {
							for (const [channel, plane] of input.entries()) output[channel]!.set(plane.map(sample => sample * restored![0]! / 10));
						},
						async close() { closes += 1; },
					};
				},
			}, (digest) => readTracktionEffectState(projectDirectory, digest)));
		},
	}, { handle: (channel, handler) => { handlers.set(channel, handler); }, documentFor: () => owner });
	const existing = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperTracktion');
	Object.defineProperty(globalThis, 'soundscaperTracktion', { configurable: true, value: {
		beginRenderArchive: bound(begin), writeRenderArchive: bound(write), finishRenderArchive: bound(finish), abortRenderArchive: bound(abort),
		readRenderFile: bound(tracktionRenderFileChannels.read), releaseRenderFile: bound(tracktionRenderFileChannels.release),
	} });
	const range = { startFrame: 0, endFrame: 512, outputFrames: 512 } as const;
	const assertPcm = (channels: readonly Float32Array[]) => {
		assert.equal(channels.length, 2);
		assert.equal(channels[0]?.length, 512);
		assert.ok(Math.abs(channels[0]![256]! - .29) < .00001);
		assert.ok(Math.abs(channels[1]![256]! + .3625) < .00001);
	};
	try {
		const render = createTracktionAudioMixRenderer(store);
		const buffered = await render(project, range, null);
		assert.ok(buffered);
		assertPcm(buffered.channels);
		const stream = await createTracktionAudioMixStream(store)({ project, range, preferStreaming: true, signal: new AbortController().signal });
		assert.ok(stream);
		try { for await (const channels of stream.chunks) assertPcm(channels); }
		finally { await stream.dispose(); }
		assert.equal(closes, 2);
		corrupt = true;
		await assert.rejects(render(project, range, null), /isolated Tracktion effect is unavailable/u);
		assert.deepEqual(await readdir(root), []);
	} finally {
		if (existing) Object.defineProperty(globalThis, 'soundscaperTracktion', existing);
		else Reflect.deleteProperty(globalThis, 'soundscaperTracktion');
		await Promise.all([service.dispose(), store.close()]);
		await rm(root, { recursive: true, force: true });
	}
});
