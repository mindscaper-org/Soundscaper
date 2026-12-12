/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { unzipSync } from 'fflate';
import { SoundscaperNativePluginStateStore } from '../desktop/soundscaper-native-plugin-state-store.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { createVideoClip, createVideoSource, createVideoTrack } from '../src/common/editor/project-media-factory.ts';
import { createContainerVideoTimingProbe } from '../src/common/editor/video-timing-demux.ts';
import { probeVideoTiming } from '../src/common/editor/video-timing-probe.ts';
import { createVideoTimingAssetPublication } from '../src/common/editor/video-timing-asset.ts';
import { canonicalMediaContentBlob } from '../src/common/media/content-digest.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime, type SoundscaperScapeNativeStore } from '../src/soundscaper/editor-scape-native.ts';
import { videoTimingProbeMedia } from './browser/fixtures/video-timing-probe-media.js';

for (const variant of ['ordinary-keys', 'video-only-shared-key', 'both-owners-shared-key', 'changed-native-body'] as const) {
	void test(`Scape save retains exact picture and plug-in bodies with ${variant}`, async context => {
		const sender = openStore(context);
		const recipient = openStore(context);
		const bytes = Uint8Array.of(0, 0x9a, 0xff, 0x43);
		const stateBody = sender.bodies.put(bytes);
		const includesState = variant !== 'video-only-shared-key';
		const sequence = { id: 'sequence', rate: { num: 25, den: 1 } };
		const entries = await Promise.all(videoTimingProbeMedia.map(async (fixture, index) => {
			const picture = Uint8Array.from(fixture.file.buffer);
			const body = new Blob([picture], { type: fixture.file.mimeType });
			const probe = await probeVideoTiming(body, { probes: [createContainerVideoTimingProbe()] });
			assert.ok(probe.decision === 'timing-asset');
			const timing = createVideoTimingAssetPublication(fixture.sourceSha256, probe.timing);
			let storageKey = `${fixture.id}-storage`;
			if (index === 0 && variant !== 'ordinary-keys') storageKey = stateBody.bodyId;
			if (index === 1 && variant === 'both-owners-shared-key') storageKey = 'native-plugin-state:archive:0';
			const source = createVideoSource({ id: fixture.id, name: fixture.file.name, mimeType: fixture.file.mimeType,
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
			return { source, clip, picture };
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
		assert.equal(nativeDescriptor?.sourceId, includesState ? stateBody.bodyId : undefined);
		if (nativeDescriptor) assert.deepEqual(contents[nativeDescriptor.entry], bytes);
		const imported = await runtime.importScapeProject(archive.blob, recipient.project, { recover: false });
		const reopened: unknown = await recipient.local.loadProject(imported.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(reopened.clips, saved.clips);
		assert.deepEqual(reopened.nativePluginStates, saved.nativePluginStates);
		assert.deepEqual(recipient.bodies.read(stateBody.bodyId)?.bytes, includesState ? bytes : undefined);
		for (const entry of entries) {
			const descriptor = archive.manifest.assets.find(({ sourceId }) => sourceId === entry.source.id);
			assert.ok(descriptor);
			assert.deepEqual(contents[descriptor.entry], entry.picture);
			const source: SoundscaperProject['sources'][number] | undefined = reopened.sources.find(({ id }) => id === entry.source.id);
			assert.ok(source?.kind === 'video');
			assert.deepEqual(source.timingAsset, entry.source.timingAsset);
			const picture = canonicalMediaContentBlob(await recipient.local.loadMediaAsset(source.storageKey));
			assert.deepEqual(new Uint8Array(await picture.arrayBuffer()), entry.picture);
		}
	});
}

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
