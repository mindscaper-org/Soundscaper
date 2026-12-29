/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { unzipSync, zipSync } from 'fflate';
import { SoundscaperNativePluginStateStore } from '../desktop/soundscaper-native-plugin-state-store.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { createAudioClip, createAudioSource, createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import type { ScapeManifest } from '../src/common/editor/scape-archive-envelope.ts';
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperNativePluginStateScapeExtension } from '../src/soundscaper/editor-native-plugin-state-scape.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime, type SoundscaperScapeNativeStore } from '../src/soundscaper/editor-scape-native.ts';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { rewriteScapeManifest, rewriteScapeProjectDocument } from './helpers/scape-archive-rewrite.js';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

for (const variant of ['ordinary-keys', 'video-only-shared-key', 'both-owners-shared-key', 'changed-native-body',
	'video-only-shared-source-id', 'both-owners-shared-source-id'] as const) {
	void test(`Scape save retains exact picture and plug-in bodies with ${variant}`, async context => {
		const sender = openStore(context);
		const recipient = openStore(context);
		const bytes = Uint8Array.of(0, 0x9a, 0xff, 0x43);
		const stateBody = sender.bodies.put(bytes);
		const includesState = !variant.startsWith('video-only');
		const collides = variant === 'both-owners-shared-source-id';
		const sequence = { id: 'sequence', rate: { num: 25, den: 1 } };
		const entries = await Promise.all(videoTimingProbeMedia.map(async (fixture, index) => {
			const picture = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([picture], { type: fixture.file.mimeType });
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			const timing = createVideoTimingAssetPublication(fixture.sourceSha256, probe.timing);
			let storageKey = `${fixture.id}-storage`;
			if (index === 0 && (variant === 'video-only-shared-key' || variant === 'both-owners-shared-key' || variant === 'changed-native-body')) storageKey = stateBody.bodyId;
			if (index === 1 && variant === 'both-owners-shared-key') storageKey = 'native-plugin-state:archive:0';
			let id: string = fixture.id;
			if (index === 0 && variant.endsWith('-source-id')) id = stateBody.bodyId;
			if (index === 1 && collides) id = `${stateBody.bodyId}:archive:0`;
			const source = createVideoSource({ id, name: fixture.file.name, mimeType: fixture.file.mimeType,
				storageKey,
				width: fixture.coded.width, height: fixture.coded.height, sampleRate: 48_000,
				sampleFrameCount: Number(probe.timing.endTicks) * 48_000 / probe.timing.timescale,
				sourceFrameCount: probe.timing.frameCount, frameRate: probe.nominalRate, contentSha256: fixture.sourceSha256,
				timingAsset: timing.reference, timingDecision: { mode: 'exact', rate: probe.nominalRate },
				characteristics: probe.characteristics, videoCodec: probe.characteristics.videoCodec,
			});
			const clip = createVideoClip({ id: `${source.id}-clip`, sourceId: source.id, sequenceId: sequence.id,
				sequenceStartFrame: index * 24, sequenceFrameCount: 1, sourceInFrame: 0, sourceFrameCount: 1,
			}, { source, sequence, projectSampleRate: 48_000 });
			await sender.local.writeMediaAsset(source.storageKey, body);
			await sender.local.writeMediaAsset(timing.reference.storageKey, new Blob([Uint8Array.from(timing.bytes)]));
			return { source, clip, picture, timingBytes: Uint8Array.from(timing.bytes) };
		}));
		const track = createVideoTrack({ id: 'pictures', clipIds: entries.map(({ clip }) => clip.id) });
		const project = createSoundscaperProject({ id: 'archive-body-custody', primarySequenceId: sequence.id,
			sequences: [{ ...sequence, trackIds: [track.id] }], tracks: [track],
			sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip),
			nativePluginStates: includesState ? [{ instanceId: 'native-effect', format: 'clap', stablePluginId: 'fixture.effect',
				binarySha256: 'ab'.repeat(32), stateBody, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0 }] : [],
		});
		assert.ok(validateSoundscaperProject(project));
		await sender.local.saveProject(project);
		const saved: unknown = await sender.local.loadProject(project.id);
		assert.ok(validateSoundscaperProject(saved));
		assert.equal(saved.sources[0]?.storageKey, entries[0]?.source.storageKey);
		const runtime = createSoundscaperScapeNativeRuntime();
		if (variant === 'changed-native-body') sender.changeRead = true;
		const exported = runtime.exportScapeProject(saved, includesState ? sender.project : sender.local);
		if (variant === 'changed-native-body') {
			await assert.rejects(exported, /native plug-in state export body failed its SHA-256/u);
			assert.deepEqual(sender.reads, [stateBody.bodyId]);
			return;
		}
		const archive = await exported;
		assert.ok(archive.blob);
		assert.deepEqual(sender.reads, includesState ? [stateBody.bodyId] : []);
		const contents = unzipSync(new Uint8Array(await archive.blob.arrayBuffer()));
		const nativeDescriptor = archive.manifest.assets.find(({ kind }) => kind === 'native-plugin-state');
		assert.deepEqual(nativeDescriptor, includesState ? {
			sourceId: collides ? `${stateBody.bodyId}:archive:1` : stateBody.bodyId,
			kind: 'native-plugin-state', entry: `native-plugin-state/${stateBody.sha256}.bin`, encoding: 'opaque-bytes-v1',
			mimeType: 'application/vnd.soundscaper.native-plugin-state', size: stateBody.byteLength, sha256: stateBody.sha256,
		} : undefined);
		if (nativeDescriptor) assert.deepEqual(contents[nativeDescriptor.entry], bytes);
		const imported = await runtime.importScapeProject(archive.blob, recipient.project, { recover: false });
		const reopened: unknown = await recipient.local.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(reopened.clips, saved.clips);
		assert.deepEqual(reopened.nativePluginStates, saved.nativePluginStates);
		assert.deepEqual(recipient.bodies.read(stateBody.bodyId)?.bytes, includesState ? bytes : undefined);
		for (const entry of entries) {
			const descriptor = archive.manifest.assets.find(({ kind, sourceId }) => kind === 'video' && sourceId === entry.source.id);
			assert.ok(descriptor);
			assert.deepEqual(contents[descriptor.entry], entry.picture);
			const source: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(({ id }) => id === entry.source.id);
			assert.ok(source?.kind === 'video');
			assert.deepEqual(source.timingAsset, entry.source.timingAsset);
			const picture = canonicalMediaContentBlob(await recipient.local.loadMediaAsset(source.storageKey));
			assert.deepEqual(new Uint8Array(await picture.arrayBuffer()), entry.picture);
			const timing = canonicalMediaContentBlob(await recipient.local.loadMediaAsset(source.timingAsset?.storageKey ?? ''));
			assert.deepEqual(new Uint8Array(await timing.arrayBuffer()), entry.timingBytes);
		}
		if (!collides && variant !== 'ordinary-keys') return;

		const archiveBlob = archive.blob;
		const rewriteDescriptor = (change: (descriptor: { sourceId: string; sha256: string }) => void) =>
			rewriteScapeManifest(archiveBlob, (value: unknown) => {
				const { assets } = value as { assets: { kind: string; sourceId: string; sha256: string }[] };
				const descriptor = assets.find(({ kind }) => kind === 'native-plugin-state');
				assert.ok(descriptor);
				change(descriptor);
			});
		const refused = openStore(context);
		const wrongAlias = await rewriteDescriptor(descriptor => { descriptor.sourceId = `${stateBody.bodyId}:archive:0`; });
		await assert.rejects(runtime.importScapeProject(wrongAlias, refused.project, { recover: false }),
			collides ? /Duplicate Scape source asset/u : /native plug-in state descriptor does not match/u);
		assert.equal(refused.bodies.read(stateBody.bodyId), null);
		if (!collides) return;

		const wrongIndex = await rewriteDescriptor(descriptor => { descriptor.sourceId = `${stateBody.bodyId}:archive:2`; });
		await assert.rejects(runtime.importScapeProject(wrongIndex, refused.project, { recover: false }), /native plug-in state descriptor does not match/u);
		assert.equal(refused.bodies.read(stateBody.bodyId), null);
		assert.ok(nativeDescriptor);
		const changedState = zipSync({ ...contents, [nativeDescriptor.entry]: Uint8Array.of(0, 0x9a, 0xff, 0x44) }, { level: 0 });
		await assert.rejects(runtime.importScapeProject(new Blob([Uint8Array.from(changedState)]), refused.project, { recover: false }),
			/failed SHA-256 verification/u);
		assert.equal(refused.bodies.read(stateBody.bodyId), null);
		const reused = await runtime.importScapeProject(archiveBlob, sender.project, { recover: false, collision: 'reuse' });
		assert.equal(reused.collision, 'reuse');
		assert.deepEqual(reused.project, saved);

		const recoverable = await rewriteScapeProjectDocument(archiveBlob, (value: unknown) => {
			const { metadata } = value as { metadata: Record<string, unknown> };
			metadata.year = 2026;
		});
		const recovered = await runtime.importScapeProject(recoverable, recipient.project, { recover: true });
		const restored: unknown = await recipient.local.loadProject(recovered.project.id);
		assert.ok(validateSoundscaperProject(restored));
		assert.notEqual(restored.id, saved.id);
		assert.deepEqual(restored.nativePluginStates, saved.nativePluginStates);
		assert.deepEqual(recipient.bodies.read(stateBody.bodyId)?.bytes, bytes);
		const recoveredManifest = recovered.manifest as ScapeManifest;
		assert.equal(recoveredManifest.assets.find(({ kind }) => kind === 'native-plugin-state')?.sourceId, nativeDescriptor.sourceId);
		for (const [index, original] of saved.clips.entries()) {
			const clip: SoundscaperProject['clips'][number] | undefined = restored.clips[index];
			const source: SoundscaperProject['sources'][number] | undefined = restored.sources.find(({ id }) => id === clip?.sourceId);
			const entry = entries[index];
			assert.ok(clip && source?.kind === 'video' && entry && source.timingAsset);
			assert.notEqual(source.id, original.sourceId);
			assert.deepEqual(clip, { ...original, sourceId: source.id });
			const picture = canonicalMediaContentBlob(await recipient.local.loadMediaAsset(source.storageKey));
			assert.deepEqual(new Uint8Array(await picture.arrayBuffer()), entry.picture);
			const timing = canonicalMediaContentBlob(await recipient.local.loadMediaAsset(source.timingAsset.storageKey));
			assert.deepEqual(new Uint8Array(await timing.arrayBuffer()), entry.timingBytes);
		}

		const lostPicture = await rewriteScapeManifest(archiveBlob, (value: unknown) => {
			const { assets } = value as { assets: { kind: string; sourceId: string; sha256: string }[] };
			const descriptor = assets.find(({ kind, sourceId }) => kind === 'video' && sourceId === stateBody.bodyId);
			assert.ok(descriptor);
			descriptor.sha256 = 'f'.repeat(64);
		});
		const lossTarget = openStore(context);
		const afterLoss = await runtime.importScapeProject(lostPicture, lossTarget.project, { recover: true });
		const remaining: unknown = await lossTarget.local.loadProject(afterLoss.project.id);
		assert.ok(validateSoundscaperProject(remaining));
		assert.deepEqual(remaining.sources.map(({ id }) => id), [`${stateBody.bodyId}:archive:0`]);
		assert.deepEqual(remaining.nativePluginStates, saved.nativePluginStates);
		const lossManifest = afterLoss.manifest as ScapeManifest;
		assert.equal(lossManifest.assets.find(({ kind }) => kind === 'native-plugin-state')?.sourceId, stateBody.bodyId);
		assert.deepEqual(lossTarget.bodies.read(stateBody.bodyId)?.bytes, bytes);
	});
}

void test('Scape Inspect and Open omit native alias indexing for an archive with only managed audio', async context => {
	const sender = openStore(context);
	const recipient = openStore(context);
	const runtime = createSoundscaperScapeNativeRuntime();
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75);
	const sources = createFixtureArray(128, (index) => createAudioSource({ id: `plain-audio-${String(index)}`,
		sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 }));
	for (const source of sources) {
		const writer = await sender.local.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
	}
	const clips = sources.map(source => createAudioClip({ id: `${source.id}-bin-clip`, sourceId: source.id, durationFrames: pcm.length }));
	const saved = createSoundscaperProject({ id: 'plain-audio-inventory', sources, projectBin: { clips } });
	const exported = await runtime.exportScapeProject(saved, sender.project);
	assert.ok(exported.blob);
	assert.equal(exported.manifest.assets.length, sources.length);
	const marker = sources.at(-1)!;
	const add = Set.prototype.add;
	let nativeIndexes = 0;
	const observed = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (value === marker.id && new Error().stack?.includes('mediaSourceIds')) nativeIndexes += 1;
		return add.call(this, value);
	});
	try {
		const inspected = await runtime.inspectScapeProject(exported.blob, null, { signal: new AbortController().signal }, { retain() {} });
		assert.equal(inspected.readOnly, false);
		const opened = await runtime.importScapeProject(exported.blob, recipient.project, { recover: false });
		assert.deepEqual(opened.project, saved);
	} finally { observed.mock.restore(); }
	const reopened: unknown = await recipient.local.loadProject(saved.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.deepEqual(reopened.sources, sources);
	assert.deepEqual(reopened.projectBin.clips, saved.projectBin.clips);
	assert.deepEqual(await readCustodyPcm(recipient.local, marker), [pcm]);
	assert.equal(nativeIndexes, 0);
});

void test('Scape native state indexes only media aliases that can claim its archive keys', async context => {
	const sender = openStore(context);
	const recipient = openStore(context);
	const runtime = createSoundscaperScapeNativeRuntime();
	const nativeBytes = Uint8Array.of(0, 0x80, 0xfe, 0xff);
	const stateBody = sender.bodies.put(nativeBytes);
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75);
	const sources = createFixtureArray(129, (index) => createAudioSource({
		id: index === 0 ? stateBody.bodyId : `guide-source-${String(index)}`,
		storageKey: index === 0 ? stateBody.bodyId : `guide-storage-${String(index)}`,
		sampleRate: 48_000, frameCount: pcm.length, channelCount: 1,
	}));
	for (const source of sources) {
		const writer = await sender.local.beginSourceWrite(source.storageKey, source);
		await writer.write([pcm]);
		await writer.commit();
	}
	const saved = createSoundscaperProject({ id: 'native-state-with-guides', sources,
		projectBin: { clips: sources.map(source => createAudioClip({
			id: `${source.id}-bin-clip`, sourceId: source.id, durationFrames: pcm.length,
		})) },
		nativePluginStates: [{ instanceId: 'native-guide-effect', format: 'clap', stablePluginId: 'fixture.guide',
			binarySha256: '34'.repeat(32), stateBody, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0 }],
	});
	const ordinaryIds = new Set(sources.slice(1).map(source => source.id));
	const ordinaryKeys = new Set(sources.slice(1).map(source => source.storageKey));
	const reopenedSources = saved.sources.map(source => ({ ...source, storageKey: source.id }));
	const add = Set.prototype.add;
	let nativeIdEntries = 0;
	let nativeKeyEntries = 0;
	const observed = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string') {
			if (ordinaryIds.has(value) && new Error().stack?.includes('mediaSourceIds')) nativeIdEntries += 1;
			if (ordinaryKeys.has(value) && new Error().stack?.includes('planExportAssets')) nativeKeyEntries += 1;
		}
		return add.call(this, value);
	});
	try {
		const archive = await runtime.exportScapeProject(saved, sender.project);
		assert.ok(archive.blob);
		const nativeDescriptor = archive.manifest.assets.find(asset => asset.kind === 'native-plugin-state');
		assert.equal(nativeDescriptor?.sourceId, `${stateBody.bodyId}:archive:0`);
		assert.equal((await runtime.inspectScapeProject(archive.blob, null,
			{ signal: new AbortController().signal }, { retain() {} })).readOnly, false);
		assert.deepEqual((await runtime.importScapeProject(archive.blob, recipient.project, { recover: false })).project,
			{ ...saved, sources: reopenedSources });
	} finally { observed.mock.restore(); }
	assert.deepEqual({ nativeIdEntries, nativeKeyEntries }, { nativeIdEntries: 0, nativeKeyEntries: 0 });
	assert.deepEqual(sender.reads, [stateBody.bodyId]);
	assert.deepEqual(recipient.bodies.read(stateBody.bodyId)?.bytes, nativeBytes);
	const first = reopenedSources[0];
	const last = reopenedSources.at(-1);
	assert.ok(first?.kind === 'audio' && last?.kind === 'audio');
	assert.deepEqual(await readCustodyPcm(recipient.local, first), [pcm]);
	assert.deepEqual(await readCustodyPcm(recipient.local, last), [pcm]);
});

void test('Scape admission still refuses incomplete or unreferenced native state inventories', async context => {
	const sender = openStore(context);
	const recipient = openStore(context);
	const runtime = createSoundscaperScapeNativeRuntime();
	const stateBody = sender.bodies.put(Uint8Array.of(0, 9, 255, 17));
	const plain = createSoundscaperProject({ id: 'plain-native-inventory' });
	const native = createSoundscaperProject({ id: plain.id, nativePluginStates: [{
		instanceId: 'native-inventory-insert', format: 'clap', stablePluginId: 'test.inventory', binarySha256: 'a'.repeat(64),
		stateBody, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0,
	}] });
	const saved = await runtime.exportScapeProject(native, sender.project);
	assert.ok(saved.blob);
	const nativeAsset = saved.manifest.assets.find(asset => asset.kind === 'native-plugin-state');
	assert.ok(nativeAsset && 'entry' in nativeAsset && typeof nativeAsset.entry === 'string');
	const stray = await rewriteScapeProjectDocument(saved.blob, (document: unknown) => {
		const project = document as Record<string, unknown>;
		project.nativePluginStates = [];
		project.featureRequirements = plain.featureRequirements;
	});
	const files = unzipSync(new Uint8Array(await saved.blob.arrayBuffer()));
	const metadata = files['manifest.json'];
	assert.ok(metadata);
	const manifest = JSON.parse(new TextDecoder().decode(metadata)) as { assets: { kind: string }[] };
	manifest.assets = manifest.assets.filter(asset => asset.kind !== 'native-plugin-state');
	files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest));
	delete files[nativeAsset.entry];
	const missing = new Blob([Uint8Array.from(zipSync(files, { level: 0 }))], { type: saved.blob.type });
	for (const input of [stray, missing]) {
		await assert.rejects(runtime.importScapeProject(input, recipient.project, { recover: false }),
			/native plug-in state inventory is incomplete or unreferenced/u);
		assert.equal(await recipient.local.loadProject(plain.id), null);
		assert.equal(recipient.bodies.read(stateBody.bodyId), null);
	}
});

void test('Scape Save and Open collect admitted native bodies without normalizing every saved state twice', async context => {
	const sender = openStore(context);
	const recipient = openStore(context);
	const runtime = createSoundscaperScapeNativeRuntime();
	const historicalBytes = Uint8Array.of(0, 0x80, 0xfe, 0xff);
	const currentBytes = Uint8Array.of(0x24, 0x8f, 0, 0xb7);
	const historicalBody = sender.bodies.put(historicalBytes);
	const currentBody = sender.bodies.put(currentBytes);
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.75);
	const source = createAudioSource({ id: historicalBody.bodyId, sampleRate: 48_000, frameCount: pcm.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'snapshot-voice', sourceId: source.id, durationFrames: pcm.length });
	const state = { instanceId: 'snapshot-tone-owner', format: 'clap', stablePluginId: 'fixture.snapshot-tone', binarySha256: '34'.repeat(32),
		stateBody: historicalBody, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0 } as const;
	let project = createSoundscaperProject({ id: 'scaped-plugin-state', sources: [source],
		projectBin: { clips: [clip] }, nativePluginStates: [state],
	});
	for (let index = 0; index < 12; index += 1) {
		project = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: `take-${String(index)}`,
			name: `Saved Take ${String(index)}`, createdAt: '2026-12-01T10:00:00.000Z' });
	}
	project = applySoundscaperProjectCommand(project, { type: 'native-plugin-state/upsert', state: { ...state, stateBody: currentBody } });
	const writer = await sender.local.beginSourceWrite(source.storageKey, source);
	await writer.write([pcm]);
	await writer.commit();
	await sender.local.saveProject(project);
	const saved: unknown = await sender.local.loadProject(project.id);
	assert.ok(validateSoundscaperProject(saved));
	const keys = Reflect.ownKeys;
	let collecting = 0;
	let validation = 0;
	const observe = context.mock.method(Reflect, 'ownKeys', (value: object) => {
		if (Object.getOwnPropertyDescriptor(value, 'instanceId')?.value === state.instanceId && Object.hasOwn(value, 'stateBody')) {
			const stack = new Error().stack?.split('\n') ?? [];
			const normalize = stack.findIndex(frame => frame.includes('at normalizeSoundscaperNativePluginStates'));
			if (normalize >= 0 && stack[normalize + 1]?.includes('at uniqueProjectBodies')) collecting++;
			if (normalize >= 0 && stack[normalize + 1]?.includes('validateAdditions')) validation++;
		}
		return keys(value);
	});
	const { archive, collectedOnSave, collectedOnOpen } = await (async () => {
		try {
			const archive = await runtime.exportScapeProject(saved, sender.project);
			assert.ok(archive.blob);
			const collectedOnSave = collecting;
			await runtime.importScapeProject(archive.blob, recipient.project, { recover: false });
			return { archive, collectedOnSave, collectedOnOpen: collecting - collectedOnSave };
		} finally { observe.mock.restore(); }
	})();
	assert.ok(archive.blob);
	const assets = unzipSync(new Uint8Array(await archive.blob.arrayBuffer()));
	assert.deepEqual(archive.manifest.assets.filter(asset => asset.kind === 'native-plugin-state').map(asset => asset.sourceId),
		[currentBody.bodyId, `${historicalBody.bodyId}:archive:0`]);
	for (const [body, bytes] of [[historicalBody, historicalBytes], [currentBody, currentBytes]] as const) {
		assert.deepEqual(assets[`native-plugin-state/${body.sha256}.bin`], bytes);
		assert.deepEqual(recipient.bodies.read(body.bodyId)?.bytes, bytes);
	}
	const reopened: unknown = await recipient.local.loadProject(project.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.deepEqual(reopened.nativePluginStates, saved.nativePluginStates);
	assert.deepEqual(readSessionSnapshots(reopened).map(({ state }) => state.nativePluginStates),
		readSessionSnapshots(saved).map(({ state }) => state.nativePluginStates));
	assert.deepEqual(await readCustodyPcm(recipient.local, source), [pcm]);

	const conflicting = await rewriteScapeProjectDocument(archive.blob, (value: unknown) => {
		const snapshot = (value as { metadata: { sessionSnapshots: { state: { nativePluginStates: { stateBody: { byteLength: number } }[] } }[] } })
			.metadata.sessionSnapshots[1];
		assert.ok(snapshot?.state.nativePluginStates[0]);
		snapshot.state.nativePluginStates[0].stateBody.byteLength += 1;
	});
	const refused = openStore(context);
	await assert.rejects(runtime.importScapeProject(conflicting, refused.project, { recover: false }), /disagree on byte length/u);
	assert.equal(await refused.local.loadProject(project.id), null);
	assert.equal(refused.bodies.read(historicalBody.bodyId), null);
	assert.ok(validation > 0, 'the owning document still validates native state');
	assert.deepEqual([collectedOnSave, collectedOnOpen], [0, 0], 'extra whole native state normalizations in the archive collector');

	const mutable = structuredClone(saved);
	const storedStates = readSessionSnapshots(mutable)[0]?.state.nativePluginStates as { stateBody: { byteLength: number } }[];
	const mutableBody = storedStates[0]?.stateBody;
	assert.ok(mutableBody);
	const extension = createSoundscaperNativePluginStateScapeExtension();
	const mutatingStore = {
		getMediaAssetMetadata: () => null,
		getNativePluginStateBodyMetadata: (id: string) => Promise.resolve().then(() => {
			mutableBody.byteLength = historicalBody.byteLength + 1;
			return sender.bodies.read(id);
		}),
	};
	const plan = await extension.planExportAssets({ project: mutable, store: mutatingStore });
	assert.deepEqual(plan.map(asset => [asset.expectedSha256, asset.size]),
		[[currentBody.sha256, currentBody.byteLength], [historicalBody.sha256, historicalBody.byteLength]]);
});

function openStore(context: TestContext) {
	const local = createSoundscaperEphemeralProjectStore();
	const database = new DatabaseSync(':memory:');
	context.after(async () => { try { await local.close(); } finally { database.close(); } });
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const bodies = new SoundscaperNativePluginStateStore(database);
	const state = { reads: [] as string[], changeRead: false };
	const native: SoundscaperScapeNativeStore = {
		getNativePluginStateBodyMetadata: id => bodies.read(id),
		loadNativePluginStateBody(id) {
			state.reads.push(id);
			const body = bodies.read(id)?.bytes;
			if (body && state.changeRead) body[0] = body[0]! ^ 0x80;
			return body ?? null;
		},
		persistNativePluginStateBody(bytes, expected) {
			const body = bodies.put(bytes);
			assert.deepEqual(body, expected);
			return body;
		},
	};
	const project = new Proxy(local as typeof local & SoundscaperScapeNativeStore, { get(target, key) {
		const owner = Object.hasOwn(native, key) ? native : target;
		const value: unknown = Reflect.get(owner, key, owner);
		return typeof value === 'function' ? value.bind(owner) : value;
	} });
	return Object.assign(state, { local, project, bodies });
}
