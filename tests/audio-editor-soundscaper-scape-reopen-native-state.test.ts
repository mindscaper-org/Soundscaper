/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { SoundscaperNativePluginStateStore } from '../desktop/soundscaper-native-plugin-state-store.ts';
import { initializeSoundscaperDesktopProjectLibraryDatabase } from '../desktop/soundscaper-project-library-database.ts';
import { createScapeOpenRequestService } from '../src/common/editor/controller/document/scape-open-request-service.ts';
import { EditorControllerLifetime } from '../src/common/editor/controller/shared/lifecycle.ts';
import { NATIVE_PLUGIN_CONTROL } from '../src/common/editor/native-plugin-realtime-contract.ts';
import { acceptNativePluginPortOffer, createNativePluginEffectNode, registerNativePluginRuntimeIdentity, releaseNativePluginRuntime }
	from '../src/common/editor/native-plugin-realtime-node.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { readSessionSnapshots } from '../src/common/editor/session-snapshots.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject, validateSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperScapeNativeRuntime, type SoundscaperScapeNativeStore } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { captureTestProperty } from './helpers/test-property-override.ts';
import { createFixtureArray, createFixtureBytes } from './helpers/generated-fixture-arrays.ts';

const PCM = Float32Array.of(0.125, -0, -0.5, 0.75);
const STATE = Uint8Array.of(0x01, 0x7f, 0x80, 0xff);

void test('Scape Open indexes native bodies once per archive admission phase', async context => {
	const sender = openStore(context);
	const recipient = openStore(context);
	const source = createAudioSource({ id: 'performance-original', sampleRate: 48_000, frameCount: PCM.length, channelCount: 1 });
	const writer = await sender.local.beginSourceWrite(source.storageKey, source);
	await writer.write([PCM]);
	await writer.commit();
	const clip = createAudioClip({ id: 'performance-clip', sourceId: source.id, durationFrames: PCM.length });
	const inputs = createFixtureArray(32, (index) => {
		const bytes = createFixtureBytes(4_096, (offset) => (index + offset) & 0xff);
		const stateBody = sender.bodies.put(bytes);
		return { bytes, stateBody, instanceId: `archive-native-${String(index)}` };
	});
	const states = inputs.map(({ instanceId, stateBody }) => ({ instanceId, stateBody, format: 'clap', stablePluginId: 'fixture.effect',
		binarySha256: '99'.repeat(32), enabled: true, bypassed: false, continuity: 'live', latencySamples: 0 }));
	const project = createSoundscaperProject({ id: 'archive-native-inventory', sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'performance-track', clipIds: [clip.id] })],
		nativePluginStates: [...states, { ...states[0]!, instanceId: 'aliased-state' }] });
	const snapshotted = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: 'snapshot', name: 'Before editing',
		createdAt: '2026-11-17T10:00:00Z' });
	const descriptor = Object.getOwnPropertyDescriptor;
	let stateBodyReads = 0;
	const bodyProbe = context.mock.method(Object, 'getOwnPropertyDescriptor', (target: object, key: PropertyKey) => {
		if (key === 'stateBody' && new Error().stack?.includes('at nextNativePluginStateMutation')) stateBodyReads++;
		return descriptor(target, key);
	});
	let saved: ReturnType<typeof applySoundscaperProjectCommand>;
	try { saved = applySoundscaperProjectCommand(snapshotted, { type: 'native-plugin-state/remove', instanceId: inputs.at(-1)!.instanceId }); }
	finally { bodyProbe.mock.restore(); }
	await sender.local.saveProject(saved);
	const runtime = createSoundscaperScapeNativeRuntime();
	const archive = await runtime.exportScapeProject(saved, sender.project);
	assert.ok(archive.blob);
	assert.equal(archive.manifest.assets.filter(({ kind }) => kind === 'native-plugin-state').length, inputs.length);
	const set = Map.prototype.set;
	let repeatedBodyInserts = 0;
	const observe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('native-plugin-state:') && value && typeof value === 'object'
			&& 'bodyId' in value && value.bodyId === key) {
			const stack = new Error().stack;
			if (stack && (stack.includes('at validateImportAssets') || stack.includes('at stageImportAssets'))
				&& !stack.includes('at uniqueProjectBodies')) repeatedBodyInserts++;
		}
		return set.call(this, key, value);
	});
	let imported: Awaited<ReturnType<typeof runtime.importScapeProject>>;
	try { imported = await runtime.importScapeProject(archive.blob, recipient.project, { recover: false }); }
	finally { observe.mock.restore(); }
	const reopened: unknown = await recipient.local.loadProject(imported.project.id);
	assert.ok(validateSoundscaperProject(reopened));
	assert.deepEqual(reopened.nativePluginStates, saved.nativePluginStates);
	assert.deepEqual(readSessionSnapshots(reopened), readSessionSnapshots(saved).map(snapshot => ({ ...snapshot, sourceBindings: {} })));
	assert.equal(recipient.publications, inputs.length);
	for (const { stateBody, bytes } of inputs) assert.deepEqual(recipient.bodies.read(stateBody.bodyId)?.bytes, bytes);
	const importedSource = reopened.sources[0];
	assert.ok(importedSource?.kind === 'audio');
	assertPcmChannelsEqual(await readCustodyPcm(recipient.local, importedSource), [PCM], 'exact signed-zero source');
	assert.equal(repeatedBodyInserts, 0, 'each archive phase needs only the already verified body map');
	assert.equal(stateBodyReads, snapshotted.nativePluginStates.length, 'removing one state reuses the admitted surviving descriptors');
});

for (const damage of ['missing-live-body', 'missing-snapshot-body', 'tampered-body', 'permission-failure', 'cancelled-read'] as const) {
	void test(`Ordinary Scape open rechecks working plug-in custody after ${damage}`, async context => {
		const recipient = openStore(context);
		const source = createAudioSource({ id: 'performance-original', sampleRate: 48_000, frameCount: PCM.length, channelCount: 1 });
		const writer = await recipient.local.beginSourceWrite(source.storageKey, source);
		await writer.write([PCM]);
		await writer.commit();
		const clip = createAudioClip({ id: 'performance-clip', sourceId: source.id, durationFrames: PCM.length });
		const body = recipient.bodies.put(STATE);
		let project = createSoundscaperProject({ id: 'saved-native-state-reopen', sources: [source], clips: [clip],
			tracks: [createAudioTrack({ id: 'performance-track', clipIds: [clip.id] })],
			nativePluginStates: [{ instanceId: 'native-effect', format: 'clap', stablePluginId: 'fixture.effect',
				binarySha256: '99'.repeat(32), stateBody: body, enabled: true, bypassed: false, continuity: 'live', latencySamples: 0 }],
		});
		if (damage === 'missing-snapshot-body') {
			project = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: 'snapshot', name: 'Before editing',
				createdAt: '2026-11-17T10:00:00Z' });
			project = applySoundscaperProjectCommand(project, { type: 'native-plugin-state/remove', instanceId: 'native-effect' });
			assert.deepEqual(project.nativePluginStates, []);
		} else attachFixtureRuntime(context, 'native-effect');
		const runtime = createSoundscaperScapeNativeRuntime();
		await recipient.local.saveProject(project);
		const initial: unknown = await recipient.local.loadProject(project.id);
		assert.ok(validateSoundscaperProject(initial));
		const saved = await runtime.exportScapeProject(initial, recipient.project);
		assert.ok(saved.blob);
		assert.deepEqual(recipient.bodies.read(body.bodyId)?.bytes, STATE);
		assert.equal(recipient.publications, 0);
		const collisions: string[] = [];
		const lifetime = new EditorControllerLifetime();
		const files = createScapeOpenRequestService({ lifetime,
			inspectScape: (file, options) => runtime.inspectScapeProject(file, recipient.project, options, { retain() {} }),
			openScape: (file, options) => {
				collisions.push(options.collision);
				return runtime.importScapeProject(file, recipient.project, options);
			},
		});
		const first = await files.openScapeFile(saved.blob, request => {
			assert.fail(`Verified unchanged working media can reuse the saved project, got ${request.kind}.`);
		});
		assert.ok('project' in first);
		assert.deepEqual(first.project, initial);
		assert.deepEqual(collisions.splice(0), ['reuse']);
		assert.equal(recipient.publications, 0);
		if (damage === 'tampered-body') {
			recipient.database.prepare('UPDATE native_plugin_state_bodies SET bytes = ? WHERE body_id = ?')
				.run(Uint8Array.of(1, 2, 3, 4), body.bodyId);
			await assert.rejects(files.openScapeFile(saved.blob, () => assert.fail('Tampered persisted bytes must be surfaced.')),
				/persisted native plug-in state body failed its content digest/u);
			assert.deepEqual(collisions, ['reuse']);
			assert.equal(recipient.publications, 0);
			return;
		}
		if (damage === 'permission-failure') {
			const failure = new DOMException('Native plug-in state access is blocked.', 'NotAllowedError');
			recipient.blocked = failure;
			await assert.rejects(files.openScapeFile(saved.blob, () => assert.fail('A blocked read must be surfaced.')), error => error === failure);
			assert.deepEqual(collisions, ['reuse']);
			assert.equal(recipient.publications, 0);
			return;
		}
		if (damage === 'cancelled-read') {
			const abort = new AbortController();
			const reason = new DOMException('Scape open cancelled during native state verification.', 'AbortError');
			recipient.onMetadataRead = () => abort.abort(reason);
			await assert.rejects(files.openScapeFile(saved.blob, () => assert.fail('Cancellation must end the current open.'),
				{ signal: abort.signal }), error => error === reason);
			assert.deepEqual(collisions, ['reuse']);
			assert.equal(recipient.publications, 0);
			return;
		}
		recipient.database.prepare('DELETE FROM native_plugin_state_bodies WHERE body_id = ?').run(body.bodyId);
		assert.equal(recipient.bodies.read(body.bodyId), null);
		const cancelled = await files.openScapeFile(saved.blob, request => {
			assert.equal(request.kind, 'collision');
			return 'cancel';
		});
		assert.ok('cancelled' in cancelled && cancelled.cancelled);
		assert.deepEqual(collisions.splice(0), ['reuse']);
		assert.equal(recipient.publications, 0);
		assert.equal(recipient.bodies.read(body.bodyId), null);
		let decisions = 0;
		const result = await files.openScapeFile(saved.blob, request => {
			assert.equal(request.kind, 'collision');
			decisions += 1;
			return 'copy';
		});
		assert.equal(decisions, 1);
		assert.deepEqual(collisions, ['reuse', 'copy']);
		assert.ok('project' in result);
		assert.notEqual(result.project.id, initial.id);
		const reopened: unknown = await recipient.local.loadProject(result.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.deepEqual(await recipient.local.loadProject(project.id), initial);
		assert.deepEqual(recipient.bodies.read(body.bodyId)?.bytes, STATE);
		assert.equal(recipient.publications, 1);
		const restored = damage === 'missing-snapshot-body'
			? applySoundscaperProjectCommand(reopened, { type: 'project/snapshot-restore', id: 'snapshot' }) : reopened;
		assert.deepEqual(restored.nativePluginStates.map(({ stateBody }) => stateBody), [body]);
		const copiedAudio = reopened.sources[0];
		assert.ok(copiedAudio?.kind === 'audio');
		assertPcmChannelsEqual(await readCustodyPcm(recipient.local, copiedAudio), [PCM], 'reopened Scape PCM');
	});
}

function attachFixtureRuntime(context: TestContext, instanceId: string): void {
	const restoreAudioWorkletNode = captureTestProperty(globalThis, 'AudioWorkletNode');
	class AttachedWorklet {
		readonly port = {
			onmessage: null as ((event: { data: { type: string; generation: number } }) => void) | null,
			postMessage: (message: { type: string }) => {
				if (message.type === NATIVE_PLUGIN_CONTROL.attach) this.port.onmessage?.({
					data: { type: NATIVE_PLUGIN_CONTROL.attached, generation: 1 },
				});
			},
		};
		disconnect() {}
	}
	globalThis.AudioWorkletNode = AttachedWorklet as unknown as typeof AudioWorkletNode;
	context.after(() => {
		releaseNativePluginRuntime(instanceId);
		restoreAudioWorkletNode();
	});
	registerNativePluginRuntimeIdentity(instanceId, 'clap');
	assert.ok(acceptNativePluginPortOffer({ instanceId, purpose: 'plugin-rpc', transport: 'message-port',
		portContractVersion: 1, generation: 1, reportedLatencyFrames: 0 }, [{ postMessage() {}, close() {} }]));
	createNativePluginEffectNode({ sampleRate: 48_000 }, { type: 'native-plugin', params: { instanceId } });
}

function openStore(context: TestContext) {
	const local = createSoundscaperEphemeralProjectStore();
	const database = new DatabaseSync(':memory:');
	context.after(async () => { try { await local.close(); } finally { database.close(); } });
	initializeSoundscaperDesktopProjectLibraryDatabase(database);
	const bodies = new SoundscaperNativePluginStateStore(database);
	const state: { publications: number; blocked?: Error; onMetadataRead?: () => void } = { publications: 0 };
	const native: SoundscaperScapeNativeStore = {
		getNativePluginStateBodyMetadata(id) {
			state.onMetadataRead?.();
			if (state.blocked) throw state.blocked;
			return bodies.read(id);
		},
		loadNativePluginStateBody: id => bodies.read(id)?.bytes ?? null,
		persistNativePluginStateBody(bytes, expected) {
			const persisted = bodies.put(bytes);
			assert.deepEqual(persisted, expected);
			state.publications += 1;
			return persisted;
		},
	};
	const project = new Proxy(local as typeof local & SoundscaperScapeNativeStore, { get(target, key) {
		const owner = Object.hasOwn(native, key) ? native : target;
		const value: unknown = Reflect.get(owner, key, owner);
		return typeof value === 'function' ? value.bind(owner) : value;
	} });
	return Object.assign(state, { local, database, bodies, project });
}
