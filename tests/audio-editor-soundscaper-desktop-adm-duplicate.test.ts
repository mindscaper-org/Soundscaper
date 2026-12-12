/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createAdmChna, createRiffAxmlChunk, createRiffChnaChunk } from '../src/common/editor/adm-metadata.ts';
import { createImportedAdmPassthroughMetadata } from '../src/common/editor/controller/import/internal/wav-import-metadata.ts';
import { createExportPlan } from '../src/common/editor/export.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { inspectWavBlobPcm } from '../src/common/editor/wav-import.js';
import { encodeWav } from '../src/common/editor/wav.js';
import {
	connectSoundscaperDesktopProjectLibraryRenderer, type SoundscaperDesktopProjectLibraryShadowStore,
} from '../src/soundscaper/desktop-project-library-renderer.ts';
import { createSoundscaperDesktopProjectStoreAdapter } from '../src/soundscaper/desktop-project-library-store-adapter.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { soundscaperBridge } from './helpers/soundscaper-desktop-library-bridge.ts';

const NOW = '2026-12-11T00:00:00.000Z';
const ENCODING = { format: 'bw64', bitDepth: 24, dither: 'none' };
const SAMPLES = Float32Array.of(0, -0.5, 0.25);

for (const edited of [false, true]) {
	test(edited ? 'an edited desktop ADM copy cannot regain passthrough after its first edit'
		: 'desktop duplication preserves a pristine imported ADM programme', async () => {
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-desktop-adm-copy-'));
		const owner = { product: 'soundscaper' as const, processId: process.pid, instanceId: 'adm-copy' };
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const previousBridge = Object.getOwnPropertyDescriptor(globalThis, 'soundscaperProjectLibraryDesktop');
		const store = createSoundscaperProjectStore({ indexedDB: createInstrumentedIndexedDB(), preferOpfs: false,
			storageManager: { estimate: async () => ({ usage: 0, quota: 1024 ** 3 }),
				persisted: async () => true, persist: async () => true } as unknown as StorageManager,
		});
		let main: SoundscaperDesktopProjectLibraryMain | undefined;
		let session: ReturnType<SoundscaperDesktopProjectLibraryMain['openSession']> | undefined;
		try {
			main = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath: root, owner, handshake,
				onLeaseLost: () => undefined, testControl: null });
			session = main.openSession(handshake);
			await store.ready();
			Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', {
				configurable: true, enumerable: true, value: Object.freeze({ v1: soundscaperBridge(main, session, handshake, {}) }),
			});
			const renderer = await connectSoundscaperDesktopProjectLibraryRenderer(PROFILE,
				{ store: store as unknown as SoundscaperDesktopProjectLibraryShadowStore });
			assert.ok(renderer);
			const adapter = createSoundscaperDesktopProjectStoreAdapter(PROFILE, { localStore: store, desktopProjectLibrary: renderer });
			const original = await importedProject();
			const source = original.sources[0]!;
			const writer = await store.beginSourceWrite(String(source.storageKey), source);
			await writer.write([SAMPLES]);
			await writer.commit();
			const before = edited ? applySoundscaperProjectCommand(original, { type: 'project/rename', title: 'Edited programme' }) : original;
			assert.deepEqual(await adapter.createScapeProjectIfAbsent(before), before);
			const copy = await adapter.duplicateProject(before.id, { id: 'adm-copy', title: 'Copied programme' });
			const nativeCopy = await session.readProjectBundle(copy.id);
			assert.ok(nativeCopy);
			assert.deepEqual(JSON.parse(nativeCopy.document) as unknown, copy);
			assert.deepEqual(await store.loadProject(copy.id), copy);
			assert.deepEqual(await adapter.loadProject(before.id), before);
			if (edited) {
				assert.throws(() => createExportPlan(copy, ENCODING), /project-revision-changed/u);
				const renamed = applySoundscaperProjectCommand(copy, { type: 'project/rename', title: 'Renamed copy' });
				assert.throws(() => createExportPlan(renamed, ENCODING), /project-revision-changed/u);
			} else {
				const reference = createExportPlan(before, ENCODING);
				const delivered = createExportPlan(copy, ENCODING);
				assert.equal(copy.revision, 0);
				assert.equal(delivered.adm?.mode, 'passthrough');
				assert.deepEqual(delivered.preDataChunks, reference.preDataChunks);
				assert.deepEqual(delivered.trailingChunks, reference.trailingChunks);
			}
		} finally {
			if (previousBridge) Object.defineProperty(globalThis, 'soundscaperProjectLibraryDesktop', previousBridge);
			else Reflect.deleteProperty(globalThis, 'soundscaperProjectLibraryDesktop');
			try { await store.close(); }
			finally {
				try { await session?.close(); }
				finally {
					try { await main?.close(); }
					finally { await rm(root, { force: true, recursive: true }); }
				}
			}
		}
	});
}

async function importedProject() {
	const wave = encodeWav([SAMPLES], { container: 'bw64', sampleRate: 48_000, bitDepth: 24, dither: 'none',
		preDataChunks: createRiffChnaChunk(createAdmChna({ layout: 'mono' })),
		trailingChunks: createRiffAxmlChunk({ programmeName: 'Pristine programme', layout: 'mono' }) });
	const descriptor = await inspectWavBlobPcm(new Blob([Uint8Array.from(wave)]));
	assert.equal(descriptor.adm?.valid, true);
	const source = createAudioSource({ id: 'source', mimeType: 'audio/wav', sampleRate: 48_000,
		frameCount: SAMPLES.length, channelCount: 1, sampleFormat: 'int24' });
	const clip = createAudioClip({ id: 'take', sourceId: source.id, durationFrames: SAMPLES.length, sourceDurationFrames: SAMPLES.length });
	const adm = createImportedAdmPassthroughMetadata({ candidate: descriptor.adm, descriptor, source, project: { revision: 0 } });
	return createSoundscaperProject({ id: 'adm-original', revision: 1, now: NOW, masterChannels: 1,
		sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })], metadata: { adm } });
}
