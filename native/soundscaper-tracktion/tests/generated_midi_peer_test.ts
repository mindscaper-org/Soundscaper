/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { launchTracktionPeer } from '../../../desktop/tracktion-peer.ts';
import { registerTracktionSnapshotRenderIpc, tracktionRenderArchiveChannels, tracktionRenderFileChannels } from '../../../desktop/tracktion-snapshot-render.ts';
import { createMidiClip, createMidiTrack } from '../../../src/common/editor/midi-factory.ts';
import { createProjectStore } from '../../../src/common/editor/storage.js';
import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { desktopRenderBridge, renderDesktopFile } from '../../../src/soundscaper/tracktion-desktop-render-host.ts';
import { createTracktionAudioMixRenderer, createTracktionAudioMixStream } from '../../../src/soundscaper/tracktion-editor-render.ts';

void test('desktop Tracktion renders a reversed generated MIDI source and preserves baked MIDI audio', async () => {
	const executable = process.env.SOUNDSCAPER_TRACKTION_TEST_PEER;
	assert.ok(executable);
	const root = await mkdtemp(join(tmpdir(), 'tracktion-generated-midi-'));
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	const handlers = new Map<string, (event: unknown, request: unknown) => unknown>();
	const owner = {};
	const stagedFiles: number[] = [];
	const service = registerTracktionSnapshotRenderIpc({ scratchRoot: root, async startPeer(location) {
		stagedFiles.push((await readdir(join(location.projectDirectory, 'media'))).length);
		return launchTracktionPeer({ ...location, executable });
	} }, { handle: (channel, handler) => { handlers.set(channel, handler); }, documentFor: () => owner });
	const bound = (channel: string) => async (request: unknown) => {
		const handler = handlers.get(channel);
		assert.ok(handler);
		return await handler(null, request);
	};
	const { begin, write, finish, abort } = tracktionRenderArchiveChannels;
	const existing = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperTracktion');
	Object.defineProperty(globalThis, 'soundscaperTracktion', { configurable: true, value: {
		beginRenderArchive: bound(begin), writeRenderArchive: bound(write), finishRenderArchive: bound(finish), abortRenderArchive: bound(abort),
		readRenderFile: bound(tracktionRenderFileChannels.read), releaseRenderFile: bound(tracktionRenderFileChannels.release),
	} });
	const sampleRate = 48_000, frames = 66_123, chunkFrames = 1024;
	const notes = [{ id: 'note', pitch: 69, channel: 0, startFrame: 0, durationFrames: 24_000, velocity: 100 }];
	const data = { version: 1, notes, interchange: { tempos: [], signatures: [], events: [{ frame: 0, status: 0xb0, data: [10, 127] }] } } as const;
	const source = { sampleRate, channelCount: 2, frameCount: frames, chunkFrames };
	const range = { startFrame: 0, endFrame: frames, outputFrames: frames };
	const signal = new AbortController().signal;
	const render = createTracktionAudioMixRenderer(store);
	try {
		await store.writeMidiSource('generated', { data, instrument: 'sine', sampleRate }, source);
		const writer = await store.beginSourceWrite('baked', source);
		for (let position = 0; position < frames; position += chunkFrames) {
			const length = Math.min(chunkFrames, frames - position);
			const value = position < 24_000 ? .25 : 0;
			await writer.write([new Float32Array(length).fill(value), new Float32Array(length).fill(-value)]);
		}
		await writer.commit();
		const forward = await render(project('generated', false), range, signal);
		assert.ok(forward);
		const output = await createTracktionAudioMixStream(store)({ project: project('generated', true), range, signal, preferStreaming: true });
		assert.ok(output);
		let offset = 0;
		try {
		const desktop = desktopRenderBridge();
		assert.ok(desktop);
		const sourceFile = await renderDesktopFile(desktop, project('generated', false), store, { start: 0, end: frames }, signal,
			{ omitMedia: () => true, midiSource: true });
		try { assert.equal(Buffer.from(await sourceFile.file.slice(0, 4).arrayBuffer()).toString(), 'RIFF'); }
		finally { await sourceFile.dispose(); }
			for await (const channels of output.chunks) {
				assert.ok(channels[0]!.every(value => value === 0));
				assert.ok(channels[1]!.every((value, index) => Math.abs(value - forward.channels[1]![frames - 1 - offset - index]!) < .002));
				offset += channels[1]!.length;
			}
		} finally { await output.dispose(); }
		assert.equal(offset, frames);
		assert.ok(forward.channels[1]!.some(value => value > .02));
		const baked = await render(project('baked', true), range, signal);
		assert.ok(baked);
		assert.ok(Math.abs(baked.channels[0]![12_000]!) < .001);
		assert.ok(baked.channels[0]![55_000]! > .2 && baked.channels[1]![55_000]! < -.2);
	assert.deepEqual(stagedFiles, [0, 0, 1, 0, 1]);
		assert.deepEqual(await readdir(root), []);
	} finally {
		if (existing) Object.defineProperty(globalThis, 'soundscaperTracktion', existing);
		else Reflect.deleteProperty(globalThis, 'soundscaperTracktion');
		await Promise.all([service.dispose(), store.close()]);
		await rm(root, { recursive: true, force: true });
	}

	function project(sourceId: string, reversed: boolean) {
		const clip = createMidiClip({ sourceId, reversed, durationFrames: frames, notes, interchange: data.interchange });
		return createSoundscaperProject({ sampleRate, masterChannels: 2, sources: [{ ...source, id: sourceId }],
			clips: [clip], tracks: [createMidiTrack({ instrument: 'sine', clipIds: [clip.id] }, sampleRate)] });
	}
});
