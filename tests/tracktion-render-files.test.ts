/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createTracktionRenderFiles } from '../desktop/tracktion-render-files.ts';
import { registerTracktionSnapshotRenderIpc, tracktionRenderArchiveChannels, tracktionRenderFileChannels } from '../desktop/tracktion-snapshot-render.ts';
import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import type { TracktionRenderFile } from '../src/soundscaper/tracktion-snapshot-render-contract.ts';

test('a desktop render file is read in bounded ranges and removed with its document', async () => {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-render-lease-'));
	const files = createTracktionRenderFiles();
	const path = join(root, 'mix.wav');
	const owner = {};
	try {
		await writeFile(path, Uint8Array.of(1, 2, 3, 4));
		const descriptor = await files.publish(owner, path, 4, () => rm(path));
		assert.deepEqual(Object.keys(descriptor).sort(), ['id', 'size']);
		const request = { id: descriptor.id, offset: 1, length: 2 };
		await assert.rejects(files.read({}, request), /unavailable/u);
		await assert.rejects(files.read(owner, { ...request, length: 4 }), /bounded/u);
		assert.deepEqual(new Uint8Array(await files.read(owner, request)), Uint8Array.of(2, 3));
		await files.revokeOwner(owner);
		assert.deepEqual(await readdir(root), []);
		await assert.rejects(files.read(owner, request), /unavailable/u);
	} finally {
		await files.dispose();
		await rm(root, { recursive: true, force: true });
	}
});

test('two spectrogram files coexist with delivery and are released with their document', async () => {
	const root = await mkdtemp(join(tmpdir(), 'tracktion-spectrogram-leases-'));
	const handlers = new Map<string, (event: unknown, value: unknown) => unknown>();
	const owner = {};
	let renders = 0;
	const runtime = registerTracktionSnapshotRenderIpc({ scratchRoot: root, async startPeer({ exchangeDirectory }) {
		return { async request(command) {
			if (command.kind !== 'renderPcmFile') throw new Error('Expected a file render');
			await writeFile(join(exchangeDirectory, 'output', `${command.asset}.wav`), Uint8Array.of(++renders));
			return { revision: 0 } as never;
		}, async close() {} };
	} }, { handle(channel, listener) { handlers.set(channel, listener); }, documentFor: event => event as object });
	try {
		const bytes = new Uint8Array(await (await legacySoundscaperArchive()).arrayBuffer());
		const call = (channel: string, value: unknown, document = owner) => handlers.get(channel)!(document, value);
		async function render(spectrogram = false) {
			const request = { maximumBytes: bytes.length, start: 0, end: 128, stream: true, ...(spectrogram && { spectrogram: true }) };
			const { writeId } = await call(tracktionRenderArchiveChannels.begin, request) as { writeId: string };
			await call(tracktionRenderArchiveChannels.write, { writeId, offset: 0, bytes });
			const { result } = await call(tracktionRenderArchiveChannels.finish, writeId) as { result: TracktionRenderFile };
			return result;
		}
		const first = await render(true), second = await render(true), delivery = await render();
		for (const [index, file] of [first, second, delivery].entries()) {
			const request = { id: file.id, offset: 0, length: 1 };
			assert.deepEqual(new Uint8Array(await call(tracktionRenderFileChannels.read, request) as ArrayBuffer), Uint8Array.of(index + 1));
			await assert.rejects(async () => call(tracktionRenderFileChannels.read, request, {}), /unavailable/u);
		}
		await assert.rejects(render(true), /cannot receive another file/u);
		assert.equal(await call(tracktionRenderFileChannels.release, first.id), true);
		assert.ok((await render(true)).id);
		await runtime.revokeOwner(owner);
		assert.deepEqual(await readdir(root), []);
	} finally {
		await runtime.dispose();
		await rm(root, { recursive: true, force: true });
	}
});
