/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake } from '../desktop/soundscaper-project-library-contract.ts';
import {
	freezeRelativeFileForSoundscaperDesktopLibraryBinding,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_ENCODING,
	SOUNDSCAPER_DESKTOP_LIBRARY_FREEZE_MEDIA_MIME_TYPE,
} from '../desktop/soundscaper-project-library-media-binding.ts';
import {
	createSoundscaperDesktopProjectLibraryTransferBodies,
	validateSoundscaperDesktopProjectLibraryHostBundle,
} from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { SoundscaperDesktopProjectLibraryTransferService } from '../desktop/soundscaper-project-library-transfer-service.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { soundscaperDesktopBodiesForProject } from '../src/soundscaper/desktop-project-library-renderer-contract.ts';
import { SOUNDSCAPER_PROJECT_RUNTIME_PROFILE } from '../src/soundscaper/editor-project-runtime-profile.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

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
	const freezes = Array.from({ length: 10 }, (_, index) => {
		const makeSource = (id: string) => createAudioSource({
			id, storageKey: id, contentSha256: 'b'.repeat(64), frameCount: 4, channelCount: 2,
			sampleRate: 48_000, originalSampleRate: 48_000, sampleFormat: 'float32', chunkFrames: 65_536,
		});
		const live = makeSource(`live-${index}`);
		const freeze = makeSource(`freeze-${index}`);
		const clip = createAudioClip({
			id: `clip-${index}`, sourceId: live.id, title: 'Live clip', timelineStartFrame: 0,
			durationFrames: 4, sourceStartFrame: 0, sourceDurationFrames: 4,
		});
		const track = createAudioTrack({
			id: `track-${index}`, name: 'Frozen track', clipIds: [clip.id],
			audioFreeze: {
				schemaVersion: 1, derivedSourceId: freeze.id, inputDigestSha256: '1'.repeat(64),
				rackDigestSha256: '2'.repeat(64), automationDigestSha256: '3'.repeat(64),
				freshnessDigestSha256: '4'.repeat(64), renderStartFrame: 0, renderFrameCount: 4,
				capturePosition: 'post-insert-pre-strip',
			},
		});
		return { live, freeze, clip, track };
	});
	const project = createSoundscaperProject({
		id: 'transfer-frozen-project', title: 'Frozen project',
		sources: freezes.flatMap(({ live, freeze }) => [live, freeze]),
		clips: freezes.map(({ clip }) => clip),
		tracks: freezes.map(({ track }) => track),
		sequences: [{ id: 'main-sequence', trackIds: freezes.map(({ track }) => track.id) }],
		primarySequenceId: 'main-sequence',
	});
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
