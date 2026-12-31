/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash as createNodeHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Script } from 'node:vm';
import { build } from 'esbuild';

import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts';
import { registerSoundscaperDesktopProjectLibraryMainIpc } from '../desktop/soundscaper-project-library-main-ipc.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import type { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { createHash } from '../desktop/soundscaper-project-library-sandbox-crypto.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

test('native Open hashes the persisted large document without copying it in the packaged sandbox preload', async context => {
	const appDataPath = await allocateTestTempDirectory('soundscaper-open-preload-digest-');
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'preload-open-digest' },
		onLeaseLost: () => undefined, testControl: null,
	}).catch(async (error: unknown) => { await rm(appDataPath, { recursive: true, force: true }); throw error; });
	context.after(async () => {
		try { await main.close(); }
		finally { await rm(appDataPath, { recursive: true, force: true }); }
	});
	const title = `${'界'.repeat(340)}🎛`;
	const project = createSoundscaperProject({ id: 'large-preload-open', title,
		metadata: { comments: 'αβγδ'.repeat(262_144) } });
	const publicationId = 'c'.repeat(48);
	const session = main.openSession(handshake);
	await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies: [] });
	const saved = await session.finishPublication({ publicationId });
	const { byteLength } = saved.project;
	assert.ok(byteLength > 2 * 1024 * 1024);

	const owner = {};
	const handlers = new Map<string, (event: unknown, value?: unknown) => unknown>();
	const registration = registerSoundscaperDesktopProjectLibraryMainIpc({
		main, ownerFor: (event: unknown) => event,
		handle: (channel: string, handler: (event: unknown, request?: unknown) => unknown) => { handlers.set(channel, handler); },
		removeHandler: (channel: string) => { handlers.delete(channel); },
	});
	try {
		let verifyPreloadBytes = false;
		let changedReply = false;
		const bridge = await openSandboxBridge(async (channel, value) => {
			const handler = handlers.get(channel);
			assert.ok(handler);
			const reply: unknown = structuredClone(await handler(owner, value));
			if (channel !== CHANNELS.readProjectBundle) return reply;
			assert.deepEqual(reply, saved);
			verifyPreloadBytes = true;
			return changedReply ? { ...saved, document: saved.document.replace('αβγδ', 'αβγγ') } : reply;
		});
		await bridge.connect();
		const catalog = await bridge.listProjects();
		assert.equal(catalog.projects[0]?.title, title);
		let snapshotBytes = 0;
		let joinedBytes = 0;
		const slice = ArrayBuffer.prototype.slice;
		const set = Uint8Array.prototype.set;
		const updateProbe = context.mock.method(ArrayBuffer.prototype, 'slice', function (this: ArrayBuffer, start = 0, end?: number): ArrayBuffer {
			if (verifyPreloadBytes && start === 0 && end === byteLength && this.byteLength === byteLength) snapshotBytes += end;
			return slice.call(this, start, end);
		});
		const digestProbe = context.mock.method(Uint8Array.prototype, 'set', function (this: Uint8Array, source: ArrayLike<number>, offset?: number): void {
			if (verifyPreloadBytes && source.length === byteLength && this.byteLength === byteLength) joinedBytes += source.length;
			set.call(this, source, offset);
		});
		try {
			for (let open = 0; open < 4; open++) {
				assert.deepEqual(await bridge.readProjectBundle(project.id), saved);
				verifyPreloadBytes = false;
			}
		} finally { updateProbe.mock.restore(); digestProbe.mock.restore(); }
		changedReply = true;
		await assert.rejects(bridge.readProjectBundle(project.id), /byte length or digest changed/u);
		assert.deepEqual({ snapshotBytes, joinedBytes }, { snapshotBytes: 0, joinedBytes: 0 });
	} finally { await registration.dispose(); }
});

test('sandbox SHA-256 consumes strings, buffers and exact views before the caller can mutate them', () => {
	const backing = Uint8Array.from({ length: 151 }, (_, index) => index);
	const bytes = backing.subarray(7, 136);
	const data = new DataView(backing.buffer, 137, 12);
	const separate = Uint8Array.of(254, 0, 19);
	const shared = new Uint8Array(new SharedArrayBuffer(17));
	shared.fill(253, 4, 12);
	const expected = createNodeHash('sha256').update('Mix 🎛').update(bytes).update(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
		.update(separate).update(shared.subarray(4, 12)).digest('hex');
	const hash = createHash('sha256').update('Mix 🎛').update(bytes).update(data).update(separate.buffer).update(shared.subarray(4, 12));
	backing.fill(0);
	separate.fill(0);
	shared.fill(0);
	assert.equal(hash.digest('hex'), expected);
	assert.throws(() => hash.update('another part'), /already finalized/u);
	assert.throws(() => hash.digest('hex'), /already finalized/u);
});

async function openSandboxBridge(invoke: (channel: string, value?: unknown) => Promise<unknown>) {
	const desktop = resolve(import.meta.dirname, '..', 'desktop');
	const bundle = await build({
		entryPoints: [join(desktop, 'soundscaper-project-library-sandbox-preload.ts')], bundle: true, platform: 'node',
		format: 'cjs', target: 'node26', external: ['electron'],
		alias: { 'node:crypto': join(desktop, 'soundscaper-project-library-sandbox-crypto.ts') }, write: false, logLevel: 'silent',
	});
	const source = bundle.outputFiles?.[0]?.text;
	assert.ok(source);
	const exposed = new Map<string, unknown>();
	// Give the generated preload only the Electron import and no Node Buffer global.
	const preload = new Script(`(function(require, Buffer) { ${source}\n})`).runInThisContext() as (load: (module: string) => unknown) => void;
	preload((module) => {
		assert.equal(module, 'electron');
		return { contextBridge: { exposeInMainWorld: (name: string, value: unknown) => { exposed.set(name, value); } }, ipcRenderer: { invoke } };
	});
	const bridge = exposed.get('soundscaperProjectLibraryDesktop') as { readonly v1: ReturnType<typeof createSoundscaperDesktopProjectLibraryMainPreloadBridge> } | undefined;
	assert.ok(bridge);
	return bridge.v1;
}
