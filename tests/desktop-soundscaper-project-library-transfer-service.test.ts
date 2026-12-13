/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts';
import { createSoundscaperDesktopProjectLibraryMainPreloadBridge } from '../desktop/soundscaper-project-library-main-preload.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import {
	freezeRelativeFileForSoundscaperDesktopLibraryBinding,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import { SoundscaperDesktopProjectLibraryPublicationHost } from '../desktop/soundscaper-project-library-publication-host.ts';
import {
	createSoundscaperDesktopProjectLibraryTransferBodies,
	validateSoundscaperDesktopProjectLibraryHostBundle,
} from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { SoundscaperDesktopProjectLibraryTransferService } from '../desktop/soundscaper-project-library-transfer-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { soundscaperDesktopBodiesForProject } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { deferred } from './helpers/async-test-control.ts';

for (const delayedMissing of [false, true]) test(delayedMissing
	? 'an earlier missing-project read cannot evict a newer transfer snapshot'
	: 'a Soundscaper transfer session validates one project bundle for all of its body chunks', async () => {
	const project = createSoundscaperProject({ id: 'transfer-cache-project', title: 'Transfer cache project' });
	const hostBundle = transferHostBundle(project);
	let bundleReads = 0;
	let releaseMissing!: () => void;
	const missing = new Promise<void>((resolve) => { releaseMissing = resolve; });
	const service = SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			async readProjectBundle() {
				bundleReads += 1;
				if (delayedMissing && bundleReads === 1) { await missing; return null; }
				return hostBundle;
			},
			async readBodyChunk() {
				throw new Error('A missing body must not reach the data plane');
			},
		},
	});
	const session = service.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	const oldRead = delayedMissing ? session.readProjectBundle(project.id) : null;
	const bundle = await session.readProjectBundle(project.id);
	assert.ok(bundle);
	if (oldRead) {
		releaseMissing();
		assert.equal(await oldRead, null);
	}
	const request = {
		projectId: project.id,
		metadataRevision: bundle.metadataRevision,
		projectRevision: bundle.project.projectRevision,
		projectSha256: bundle.project.sha256,
		body: {
			kind: 'audio-freeze',
			encoding: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
			bindingId: `f${'a'.repeat(64)}`,
			sourceId: 'missing-source',
			storageKey: 'missing-storage',
			mimeType: SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
			byteLength: 4,
			sha256: 'b'.repeat(64),
		},
		offset: 0,
		length: 4,
	};

	await assert.rejects(session.readBodyChunk(request), /body descriptor changed/iu);
	await assert.rejects(session.readBodyChunk(request), /body descriptor changed/iu);
	assert.equal(bundleReads, delayedMissing ? 2 : 1);
});

test('four cold PCM ranges share one pending bundle read within the same snapshot and signal', async () => {
	const project = frozenTransferProject(1);
	const hostBundle = transferHostBundle(project);
	const request = firstBodyRequest(hostBundle);
	const signal = new AbortController().signal;
	const ready = deferred<void>();
	const pcm = Uint8Array.from({ length: 36 }, (_, index) => index);
	let bundleReads = 0;
	const service = SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			async readProjectBundle() {
				bundleReads++;
				await ready.promise;
				return hostBundle;
			},
			readBodyChunk: (_body: unknown, { offset, length }: { offset: number; length: number }) => (
				Promise.resolve(pcm.slice(offset, offset + length))
			),
		},
	});
	const session = service.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	const offsets = [0, 4, 8, 12];
	const results = Promise.all(offsets.map(offset => session.readBodyChunk({ ...request, offset, signal })));
	ready.resolve();
	assert.deepEqual(await results, offsets.map(offset => pcm.slice(offset, offset + request.length)));
	assert.equal(bundleReads, 1);
});

test('native PCM ranges return their freshly read buffers while preserving range and abort checks',
	{ timeout: 10_000 }, async context => {
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-owned-range-reply-'));
		context.after(() => rm(root, { recursive: true, force: true }));
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const main = await SoundscaperDesktopProjectLibraryMain.start({
			appDataPath: root, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-owned-range' },
			onLeaseLost: () => undefined, testControl: null,
		});
		try {
			const session = main.openSession(handshake);
			const frameCount = 131_072;
			const chunkFrames = 16_384;
			const length = 4 + chunkFrames * 2 * 4;
			const bytes = Buffer.alloc(frameCount / chunkFrames * length);
			for (let offset = 0; offset < bytes.byteLength; offset += length) {
				bytes.writeUInt32LE(chunkFrames, offset);
				bytes.writeFloatLE(offset / bytes.byteLength, offset + 4);
			}
			const sha256 = createHash('sha256').update(bytes).digest('hex');
			const project = frozenTransferProject(1, { frameCount, chunkFrames, sha256, dryTrackCount: 128 });
			const publicationId = 'c'.repeat(48);
			const { bodies } = transferHostBundle(project);
			await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project, bodies });
			await session.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes });
			const saved = await session.finishPublication({ publicationId });
			const body = saved.bodies[0]!;
			const request = { ...firstBodyRequest(transferHostBundle(project)), metadataRevision: saved.metadataRevision, length, body };
			const trackProjection = context.mock.fn(Array.prototype.flatMap);
			const originalFlatMap = Object.getOwnPropertyDescriptor(Array.prototype, 'flatMap')!;
			Object.defineProperty(Array.prototype, 'flatMap', { ...originalFlatMap, value: trackProjection });
			try {
				for (let openIndex = 0; openIndex < 4; openIndex++) {
					assert.deepEqual(await session.readProjectBundle(project.id), saved);
				}
			} finally { Object.defineProperty(Array.prototype, 'flatMap', originalFlatMap); }
			const unrelatedTrackProjections = trackProjection.mock.calls.reduce((count, { this: tracks }) => {
				const last: unknown = Array.isArray(tracks) ? tracks.at(-1) : null;
				return last !== null && typeof last === 'object' && 'id' in last && last.id === 'dry-track-127'
					? count + 128 : count;
			}, 0);
			assert.equal(unrelatedTrackProjections, 128, 'the unchanged document is projected only on the first Open');
			await session.readBodyChunk(request);
			const { libraryRoot } = createSoundscaperDesktopProjectLibraryPaths(root);
			const probe = await open(join(libraryRoot, 'media', freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId)), 'r');
			const prototype = Object.getPrototypeOf(probe) as {
				read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
			};
			const read = prototype.read;
			await probe.close();
			const buffers = new Set<Uint8Array>();
			const paused = deferred<void>();
			const release = deferred<void>();
			const releaseRead = () => { release.resolve(); };
			let pauseRead = false;
			context.mock.method(prototype, 'read', async function (this: FileHandle,
				buffer: Uint8Array, offset: number, size: number, position: number,
			) {
				if (buffer.byteLength === length) {
					buffers.add(buffer);
					if (pauseRead) { paused.resolve(); await release.promise; }
				}
				return read.call(this, buffer, offset, size, position);
			});
			const copy = context.mock.method(Uint8Array, 'from');
			const ownKeys = Reflect.ownKeys;
			let requestChecks = 0;
			let descriptorChecks = 0;
			const admissionProbe = context.mock.method(Reflect, 'ownKeys', (value: object) => {
				const keys = ownKeys(value);
				if (keys.includes('projectSha256') && keys.includes('body') && keys.includes('offset')) requestChecks++;
				if (keys.includes('bindingId') && keys.includes('sourceId') && keys.includes('storageKey')) descriptorChecks++;
				return keys;
			});
			try {
				for (let offset = 0; offset < bytes.byteLength; offset += length) {
					const reply = await session.readBodyChunk({ ...request, offset });
					assert.deepEqual(Buffer.from(reply), bytes.subarray(offset, offset + length));
					assert.ok(buffers.has(reply));
					reply.fill(0xff);
				}
			} finally { admissionProbe.mock.restore(); }
			assert.equal(buffers.size, 8);
			assert.equal(copy.mock.calls.filter(({ arguments: [value] }) => buffers.has(value as Uint8Array)).length, 0);
			assert.deepEqual(Buffer.from(await session.readBodyChunk(request)), bytes.subarray(0, length));
			await assert.rejects(session.readBodyChunk({ ...request, offset: bytes.byteLength }), /bounded body range/u);
			await assert.rejects(session.readBodyChunk({ ...request, signal: new AbortController().signal }), /cannot carry a signal across IPC/u);
			pauseRead = true;
			context.signal.addEventListener('abort', releaseRead, { once: true });
			const refused = assert.rejects(session.readBodyChunk(request), /session is closed/u);
			try {
				await paused.promise;
				const closing = session.close();
				release.resolve();
				await refused;
				await closing;
			} finally {
				release.resolve();
				context.signal.removeEventListener('abort', releaseRead);
			}
			assert.deepEqual({ requestChecks, descriptorChecks }, { requestChecks: 8, descriptorChecks: 16 });
		} finally { await main.close(); }
	});

test('a raw transfer host with the native prototype still detaches reusable range buffers', async () => {
	const hostBundle = transferHostBundle(frozenTransferProject(1));
	const request = firstBodyRequest(hostBundle);
	const backing = Uint8Array.of(0, 1, 2, 3, 4, 5);
	const borrowed = backing.subarray(1, 5);
	const host = Object.freeze(Object.assign(Object.create(SoundscaperDesktopProjectLibraryPublicationHost.prototype) as object, {
		readProjectBundle: () => Promise.resolve(hostBundle),
		readBodyChunk: () => Promise.resolve(borrowed),
	}));
	const session = SoundscaperDesktopProjectLibraryTransferService.create({ host }).openSession(createSoundscaperDesktopProjectLibraryHandshake());
	const first = await session.readBodyChunk(request);
	backing.fill(6);
	const second = await session.readBodyChunk(request);
	assert.deepEqual(first, Uint8Array.of(1, 2, 3, 4));
	assert.deepEqual(second, Uint8Array.of(6, 6, 6, 6));
	assert.equal(first.byteOffset, 0);
	assert.equal(first.buffer.byteLength, request.length);
});

test('cold PCM ranges keep unrelated abort signals and snapshot revisions independent', async () => {
	const hostBundle = transferHostBundle(frozenTransferProject(1));
	const request = firstBodyRequest(hostBundle);
	const controller = new AbortController();
	const ready = deferred<void>();
	let bundleReads = 0;
	const stopped = new Error('one transfer authority was revoked');
	const service = SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			async readProjectBundle() {
				bundleReads++;
				await ready.promise;
				return hostBundle;
			},
			readBodyChunk: () => Promise.resolve(Uint8Array.of(1, 2, 3, 4)),
		},
	});
	const session = service.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	const results = Promise.allSettled([
		session.readBodyChunk({ ...request, signal: controller.signal }),
		session.readBodyChunk(request),
		session.readBodyChunk({ ...request, metadataRevision: request.metadataRevision + 1 }),
	]);
	controller.abort(stopped);
	ready.resolve();
	assert.deepEqual((await results).slice(0, 2), [
		{ status: 'rejected', reason: stopped },
		{ status: 'fulfilled', value: Uint8Array.of(1, 2, 3, 4) },
	]);
	assert.equal((await results)[2]?.status, 'rejected');
	assert.equal(bundleReads, 3);
});

test('a range cannot join an older bundle lookup after an explicit read finds no project', async () => {
	const hostBundle = transferHostBundle(frozenTransferProject(1));
	const request = firstBodyRequest(hostBundle);
	const ready = deferred<void>();
	let lookups = 0;
	const pcm = Uint8Array.of(1, 2, 3, 4);
	const service = SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			async readProjectBundle() {
				if (++lookups !== 1) return null;
				await ready.promise;
				return hostBundle;
			},
			readBodyChunk: () => Promise.resolve(pcm),
		},
	});
	const session = service.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	const first = session.readBodyChunk(request);
	assert.equal(await session.readProjectBundle(request.projectId), null);
	const refused = assert.rejects(session.readBodyChunk(request), /project snapshot changed/u);
	ready.resolve();
	await refused;
	assert.deepEqual(await first, pcm);
	assert.equal(lookups, 3);
});

test('preload keeps an exact owned IPC chunk and bounds a wider backing buffer', async () => {
	const request = firstBodyRequest(transferHostBundle(frozenTransferProject(1)));
	const sender = Uint8Array.of(1, 2, 3, 4);
	let reply: unknown = structuredClone(sender);
	const bridge = createSoundscaperDesktopProjectLibraryMainPreloadBridge({
		invoke(channel: string, value: unknown) {
			if (channel === SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.handshake) return Promise.resolve(value);
			assert.equal(channel, SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS.readBodyChunk);
			return Promise.resolve(reply);
		},
	});
	await bridge.connect();

	const result = await bridge.readBodyChunk(request);
	assert.equal(result, reply);
	result[0] = 9;
	assert.equal(sender[0], 1);

	reply = Uint8Array.of(9, 1, 2, 3, 4, 9).subarray(1, 5);
	const bounded = await bridge.readBodyChunk(request);
	assert.deepEqual(bounded, sender);
	assert.equal(bounded.buffer.byteLength, sender.byteLength);
	reply = new Uint8Array(new SharedArrayBuffer(request.length));
	const detached = await bridge.readBodyChunk(request);
	assert.ok(detached.buffer instanceof ArrayBuffer);
	reply = Uint8Array.of(1, 2, 3);
	await assert.rejects(bridge.readBodyChunk(request), /chunk length is invalid/u);
	reply = [1, 2, 3, 4];
	await assert.rejects(bridge.readBodyChunk(request), /chunk must be binary data/u);
});

test('main rejects an oversized transfer document before encoding it', (context) => {
	const project = createSoundscaperProject({ id: 'transfer-size-project', title: 'Transfer size project' });
	const hostBundle = transferHostBundle(project);
	const document = hostBundle.document + ' ';
	const encoding = context.mock.method(TextEncoder.prototype, 'encode', TextEncoder.prototype.encode);
	assert.throws(() => validateSoundscaperDesktopProjectLibraryHostBundle({ ...hostBundle, document }, project.id),
		/document byte length or digest changed/u);
	assert.equal(encoding.mock.calls.filter(({ arguments: [value] }) => value === document).length, 0);
});

test('body chunks compare the addressed freeze descriptor without serializing it', async (context) => {
	const project = frozenTransferProject(10);
	const inventoryScans = context.mock.fn(Array.prototype.filter);
	const clipScans = context.mock.fn(Array.prototype.some);
	const originalFilter = Object.getOwnPropertyDescriptor(Array.prototype, 'filter')!;
	const originalSome = Object.getOwnPropertyDescriptor(Array.prototype, 'some')!;
	let hostBundle: ReturnType<typeof transferHostBundle>;
	let rendererBodies: ReturnType<typeof soundscaperDesktopBodiesForProject>;
	Object.defineProperty(Array.prototype, 'filter', { ...originalFilter, value: inventoryScans });
	Object.defineProperty(Array.prototype, 'some', { ...originalSome, value: clipScans });
	try {
		hostBundle = transferHostBundle(project);
		rendererBodies = soundscaperDesktopBodiesForProject(
			SOUNDSCAPER_PROJECT_RUNTIME_PROFILE, project, hostBundle.metadata.projects[0]!.sha256,
		);
	} finally {
		Object.defineProperty(Array.prototype, 'filter', originalFilter);
		Object.defineProperty(Array.prototype, 'some', originalSome);
	}
	assert.deepEqual(rendererBodies.bodies, hostBundle.bodies);
	assert.equal(inventoryScans.mock.calls.filter(({ this: records }) => {
		const first: unknown = Array.isArray(records) ? records[0] : null;
		return first !== null && typeof first === 'object' && 'id' in first && first.id === 'live-0';
	}).length, 0, 'derive and validate every freeze without rescanning the source inventory');
	const clipInventoryScans = clipScans.mock.calls.filter(({ this: records }) => {
		const first: unknown = Array.isArray(records) ? records[0] : null;
		return first !== null && typeof first === 'object' && 'id' in first && first.id === 'clip-0';
	}).length;
	assert.ok(clipInventoryScans <= 15, `retained clip ownership made ${String(clipInventoryScans)} inventory scans`);

	const bytes = Uint8Array.of(1, 2, 3, 4);
	const service = SoundscaperDesktopProjectLibraryTransferService.create({
		host: {
			readProjectBundle: () => Promise.resolve(hostBundle),
			readBodyChunk: () => Promise.resolve(bytes),
		},
	});
	const session = service.openSession(createSoundscaperDesktopProjectLibraryHandshake());
	const bundle = await session.readProjectBundle(project.id);
	assert.ok(bundle);
	assert.equal(bundle.bodies.length, 10);
	const body = bundle.bodies.at(-1)!;
	const stringify = JSON.stringify;
	let descriptorSerializations = 0;
	context.mock.method(JSON, 'stringify', (value: unknown) => {
		if (value && typeof value === 'object' && Object.hasOwn(value, 'bindingId')) descriptorSerializations += 1;
		return stringify(value);
	});
	assert.deepEqual(await session.readBodyChunk({
		projectId: project.id,
		metadataRevision: bundle.metadataRevision,
		projectRevision: bundle.project.projectRevision,
		projectSha256: bundle.project.sha256,
		body,
		offset: 0,
		length: 4,
	}), bytes);
	assert.equal(descriptorSerializations, 0);
	await assert.rejects(session.readBodyChunk({
		projectId: project.id,
		metadataRevision: bundle.metadataRevision,
		projectRevision: bundle.project.projectRevision,
		projectSha256: bundle.project.sha256,
		body: { ...body, sha256: 'c'.repeat(64) },
		offset: 0,
		length: 4,
	}), /body descriptor changed/iu);
});

function frozenTransferProject(trackCount: number, {
	frameCount = 4, chunkFrames = 65_536, sha256 = 'b'.repeat(64), dryTrackCount = 0,
} = {}) {
	const freezes = Array.from({ length: trackCount }, (_, index) => {
		const makeSource = (id: string) => createAudioSource({
			id, storageKey: id, contentSha256: sha256, frameCount, channelCount: 2,
			sampleRate: 48_000, originalSampleRate: 48_000, sampleFormat: 'float32', chunkFrames,
		});
		const live = makeSource(`live-${index}`);
		const freeze = makeSource(`freeze-${index}`);
		const clip = createAudioClip({
			id: `clip-${index}`, sourceId: live.id, title: 'Live clip', timelineStartFrame: 0,
			durationFrames: frameCount, sourceStartFrame: 0, sourceDurationFrames: frameCount,
		});
		const track = createAudioTrack({
			id: `track-${index}`, name: 'Frozen track', clipIds: [clip.id],
			audioFreeze: {
				schemaVersion: 1, derivedSourceId: freeze.id, inputDigestSha256: '1'.repeat(64),
				rackDigestSha256: '2'.repeat(64), automationDigestSha256: '3'.repeat(64),
				freshnessDigestSha256: '4'.repeat(64), renderStartFrame: 0, renderFrameCount: frameCount,
				capturePosition: 'post-insert-pre-strip',
			},
		});
		return { live, freeze, clip, track };
	});
	const tracks = [
		...freezes.map(({ track }) => track),
		...Array.from({ length: dryTrackCount }, (_, index) => createAudioTrack({ id: `dry-track-${index}`, name: `Dry ${index}` })),
	];
	return createSoundscaperProject({
		id: 'transfer-frozen-project', title: 'Frozen project',
		sources: freezes.flatMap(({ live, freeze }) => [live, freeze]),
		clips: freezes.map(({ clip }) => clip),
		tracks,
		sequences: [{ id: 'main-sequence', trackIds: tracks.map(track => track.id) }],
		primarySequenceId: 'main-sequence',
	});
}

function transferHostBundle(project: ReturnType<typeof createSoundscaperProject>) {
	const document = JSON.stringify(project);
	const bytes = new TextEncoder().encode(document);
	const projectSha256 = createHash('sha256').update(bytes).digest('hex');
	const row = {
		id: 'transfercache',
		projectId: project.id,
		name: project.title,
		metadataFile: `transfercache/${String(project.revision)}-${projectSha256}.json`,
		preferredProduct: 'soundscaper',
		updatedAtMs: 0,
		schemaFamily: 'soundscaper',
		schemaVersion: 1,
		projectRevision: project.revision,
		byteLength: bytes.byteLength,
		sha256: projectSha256,
	} as const;
	const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(project, projectSha256);
	const media = bodies.map(body => ({
		id: body.bindingId,
		category: body.kind,
		relativeFile: freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId),
		byteLength: body.byteLength,
		sha256: body.sha256,
	}));
	return { metadata: { schemaVersion: 1, revision: 1, projects: [row], media }, document, bodies };
}

function firstBodyRequest(hostBundle: ReturnType<typeof transferHostBundle>) {
	const row = hostBundle.metadata.projects[0]!;
	return {
		projectId: row.projectId,
		metadataRevision: hostBundle.metadata.revision,
		projectRevision: row.projectRevision,
		projectSha256: row.sha256,
		body: hostBundle.bodies[0]!,
		offset: 0,
		length: 4,
	};
}
