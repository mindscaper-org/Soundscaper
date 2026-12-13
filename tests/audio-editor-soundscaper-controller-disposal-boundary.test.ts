/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { register } from 'node:module';
import test, { type TestContext } from 'node:test';

import type { SoundscaperPersistentDeliveryRendererBridge } from
	'../src/common/editor/controller/export/internal/delivery/soundscaper-persistent-delivery-ui-service.ts';
import { createAudioEditorFileService } from '../src/common/editor/file-service.js';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createInstrumentedIndexedDB } from './helpers/instrumented-indexeddb.js';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';

const assetLoader = `
	export async function resolve(specifier, context, nextResolve) {
		if (specifier === '@ffmpeg/core?url' || specifier === '@ffmpeg/core/wasm?url') {
			return { url: 'data:text/javascript,export default "mock-ffmpeg-asset"', shortCircuit: true };
		}
		return nextResolve(specifier, context);
	}
`;

register(`data:text/javascript,${encodeURIComponent(assetLoader)}`, import.meta.url);

const { createSoundscaperAudioEditorController } = await import('../src/soundscaper/editor-controller.ts');
const { createSoundscaperEditorProjectEnvironment } = await import(
	'../src/soundscaper/editor-project-environment.ts'
);

test('Soundscaper closes edit authority before awaiting product disposal', async () => {
	const environment = await createEnvironment();
	const controller = createSoundscaperAudioEditorController(environment);
	try {
		await controller.ready;
		let nested: Promise<void> | undefined;
		const unsubscribe = controller.subscribe(() => {
			if (controller.getSnapshot().phase === 'disposing') nested = controller.dispose();
		});
		const pending = controller.dispose();
		assert.equal(nested, pending);
		unsubscribe();
		assert.equal(controller.getSnapshot().phase, 'disposing');
		assert.throws(() => controller.actions.project.create(), { code: 'DISPOSED' });
		assert.throws(() => controller.actions.audioAutomation.setMode('read'), { code: 'DISPOSED' });
		assert.throws(() => controller.actions.audioFreeze.freeze('track'), { code: 'DISPOSED' });
		await pending;
	} finally {
		await controller.dispose().catch(() => undefined);
		await environment.close();
	}
});

test('explicit early disposal fencing also closes product actions', async () => {
	const environment = await createEnvironment();
	const controller = createSoundscaperAudioEditorController(environment);
	try {
		await controller.ready;
		controller.beginDisposal();
		assert.equal(controller.getSnapshot().phase, 'disposing');
		assert.throws(() => controller.actions.audioAutomation.setMode('read'), { code: 'DISPOSED' });
		assert.throws(() => controller.actions.audioFreeze.freeze('track'), { code: 'DISPOSED' });
	} finally {
		await controller.dispose().catch(() => undefined);
		await environment.close();
	}
});

test('closing a background project tab preserves the current project automation', async () => {
	const environment = await createEnvironment();
	const controller = createSoundscaperAudioEditorController(environment);
	const background = createSoundscaperProject({ id: 'background-tab', title: 'Background' });
	const current = createSoundscaperProject({
		id: 'current-tab', title: 'Current', tracks: [{ id: 'voice', type: 'audio' }],
		automationLanes: [{
			id: 'voice-gain', address: { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'initial', position: 0, value: 0.5 }], segments: [],
		}],
	});
	try {
		await controller.ready;
		await controller.actions.project.open(background);
		await controller.actions.project.open(current);
		const automation = controller.actions.audioAutomation;
		const armed = automation.setMode('touch', 'voice-gain');
		assert.equal((await controller.actions.project.close(background.id, { discard: true })).closed, true);
		assert.equal(controller.project?.id, current.id);
		assert.deepEqual(automation.getSnapshot(), armed);

		const activeClose = controller.actions.project.close(current.id, { discard: true });
		const closingMode = automation.getSnapshot().mode;
		assert.equal((await activeClose).closed, true);
		assert.equal(closingMode, 'read');
		assert.notEqual(controller.project?.id, current.id);
	} finally {
		await controller.dispose();
		await environment.close();
	}
});

void test('the active tab and Open Recent preserve armed automation on the same reopened project', async context => {
	useSilentNativeAudio(context);
	const environment = await createEnvironment();
	const sender = createSoundscaperEphemeralProjectStore();
	const controller = createSoundscaperAudioEditorController(environment);
	const samples = Float32Array.of(0.125, -0, -0.5, 0.25);
	const source = createAudioSource({ id: 'tab-voice', sampleRate: 48_000, frameCount: samples.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'tab-dialogue', sourceId: source.id, durationFrames: samples.length });
	const project = createSoundscaperProject({ id: 'tab-automation', title: 'Dialogue',
		sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })],
		automationLanes: [{
			id: 'voice-gain', address: { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'initial', position: 0, value: 0.5 }], segments: [],
		}],
	});
	try {
		await controller.ready;
		const otherTab = await controller.actions.project.create({ title: 'Another project' });
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([samples]);
		await writer.commit();
		const archive = await createSoundscaperScapeNativeRuntime().exportScapeProject(project, sender);
		assert.ok(archive.blob);
		await controller.actions.project.openScapeFile(new File([archive.blob], 'Dialogue.sscape'), () => 'copy');
		const opening = controller.project;
		assert.ok(opening);
		const automation = controller.actions.audioAutomation;
		for (const mode of ['touch', 'write'] as const) {
			const armed = automation.setMode(mode, 'voice-gain');
			assert.equal(armed.active, false);
			const reopened = controller.actions.project.openById(opening.id);
			assert.equal(controller.getSnapshot().projectActivationPending, false);
			await reopened;
			assert.deepEqual(automation.getSnapshot(), armed, mode);
			assert.equal(controller.project, opening, 'the active tab should retain the same document');
			await controller.actions.project.openRecent(opening.id);
			assert.equal(controller.project, opening, 'the active recent entry should retain the same document');
			assert.deepEqual(automation.getSnapshot(), armed, `Open Recent keeps ${mode} armed`);
			assert.deepEqual(await controller.actions.project.openRecent(), controller.getSnapshot().recentProjects);
			assert.deepEqual(automation.getSnapshot(), armed, 'listing recent projects keeps automation armed');
		}
		assertPcmChannelsEqual(await readCustodyPcm(environment.controllerStore, source), [samples], 'retained signed-zero PCM');

		const adopt = controller.actions.project.openById(opening.id, { adoptSessionRevision: true });
		assert.equal(controller.getSnapshot().projectActivationPending, true);
		assert.equal(automation.getSnapshot().mode, 'read');
		await adopt;
		assert.equal(controller.project?.id, opening.id);

		automation.setMode('touch', 'voice-gain');
		const switched = controller.actions.project.openRecent(otherTab);
		assert.equal(controller.getSnapshot().projectActivationPending, true);
		assert.equal(automation.getSnapshot().mode, 'read');
		await switched;
		assert.equal(controller.project?.id, otherTab);
	} finally {
		await controller.dispose();
		await environment.close();
		await sender.close();
	}
});

void test('Replace in the Scape Open dialog disarms automation owned by the earlier active revision', async context => {
	useSilentNativeAudio(context);
	const environment = await createEnvironment();
	const sender = createSoundscaperEphemeralProjectStore();
	const controller = createSoundscaperAudioEditorController(environment);
	const samples = Float32Array.of(0.125, -0, -0.5, 0.25);
	const source = createAudioSource({ id: 'replace-voice', sampleRate: 48_000, frameCount: samples.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'replace-dialogue', sourceId: source.id, durationFrames: samples.length });
	const lane = { id: 'voice-gain', address: { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' },
		timebase: 'absolute-samples', points: [{ id: 'initial', position: 0, value: 0.5 }], segments: [] };
	const opening = createSoundscaperProject({ id: 'replace-active-scape', title: 'Working dialogue',
		sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })], automationLanes: [lane],
	});
	const replacement = createSoundscaperProject({ ...opening, title: 'Archived dialogue', revision: opening.revision + 1,
		automationLanes: [{ ...lane, points: [{ id: 'replacement', position: 0, value: 0.25 }] }],
	});
	try {
		await controller.ready;
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([samples]);
		await writer.commit();
		const runtime = createSoundscaperScapeNativeRuntime();
		const original = await runtime.exportScapeProject(opening, sender);
		assert.ok(original.blob);
		await controller.actions.project.openScapeFile(new File([original.blob], 'Original.sscape'), () => 'copy');
		await controller.actions.project.save();
		const current = clipboardProject(controller.project);
		const exact = await runtime.exportScapeProject(current, environment.controllerStore);
		assert.ok(exact.blob);
		const archived = await runtime.exportScapeProject(replacement, sender);
		assert.ok(archived.blob);
		const incoming = new File([archived.blob], 'Archived.sscape');
		const automation = controller.actions.audioAutomation;
		const armed = automation.setMode('touch', 'voice-gain');
		const originalGeneration = controller.captureProjectGeneration(current.id);
		assert.deepEqual(await controller.actions.project.openScapeFile(incoming, request => {
			assert.equal(request.kind, 'collision');
			return 'cancel';
		}), { cancelled: true });
		assert.deepEqual(automation.getSnapshot(), armed);
		assert.deepEqual(controller.captureProjectGeneration(current.id), originalGeneration);
		await controller.actions.project.openScapeFile(new File([exact.blob], 'Exact.sscape'), () => assert.fail('Exact reopen should reuse the active tab.'));
		assert.deepEqual(automation.getSnapshot(), armed);
		assert.deepEqual(controller.captureProjectGeneration(current.id), originalGeneration);
		await controller.actions.project.rename('Locally edited dialogue');
		const local = clipboardProject(controller.project);
		assert.equal(local.revision, replacement.revision);
		assert.deepEqual(automation.getSnapshot(), armed);
		assert.deepEqual(controller.captureProjectGeneration(current.id), originalGeneration);

		await controller.actions.project.openScapeFile(incoming, request => {
			assert.equal(request.kind, 'collision');
			return 'replace';
		});
		const adopted = clipboardProject(controller.project);
		assert.equal(adopted.id, current.id);
		assert.equal(adopted.revision, local.revision);
		assert.equal(adopted.title, replacement.title);
		assert.deepEqual(adopted.automationLanes, replacement.automationLanes);
		assert.notDeepEqual(controller.captureProjectGeneration(current.id), originalGeneration);
		assertPcmChannelsEqual(await readCustodyPcm(environment.controllerStore, source), [samples], 'retained signed-zero PCM');
		assert.equal(automation.getSnapshot().mode, 'read');
		assert.equal(automation.getSnapshot().laneId, null);
	} finally {
		await controller.dispose();
		await environment.close();
		await sender.close();
	}
});

void test('Cancel on desktop Close preserves the armed automation lane in a reopened project', async () => {
	const environment = await createEnvironment();
	const sender = createSoundscaperEphemeralProjectStore();
	const decisions = ['cancel', 'discard'] as const;
	let prompts = 0;
	const fileService = createAudioEditorFileService({ bridge: {
		restoreProjectFile: async () => null,
		confirmProjectSave: async () => decisions[prompts++] ?? 'cancel',
	} });
	const controller = createSoundscaperAudioEditorController(environment, { fileService });
	const samples = Float32Array.of(0.125, -0, -0.5, 0.25);
	const source = createAudioSource({ id: 'real-voice', sampleRate: 48_000, frameCount: samples.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'dialogue', sourceId: source.id, durationFrames: samples.length });
	const project = createSoundscaperProject({ id: 'close-cancel-automation', title: 'Saved Dialogue',
		sources: [source], clips: [clip], tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })],
		automationLanes: [{
			id: 'voice-gain', address: { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'initial', position: 0, value: 0.5 }], segments: [],
		}],
	});
	try {
		await controller.ready;
		const writer = await sender.beginSourceWrite(source.storageKey, source);
		await writer.write([samples]);
		await writer.commit();
		const archive = await createSoundscaperScapeNativeRuntime().exportScapeProject(project, sender);
		assert.ok(archive.blob);
		await controller.actions.project.openScapeFile(new File([archive.blob], 'Dialogue.sscape'), () => 'copy');
		await controller.actions.project.rename('Edited dialogue');
		const opening = clipboardProject(controller.project);
		const automation = controller.actions.audioAutomation;
		const armed = automation.setMode('touch', 'voice-gain');
		assert.equal(armed.active, false);

		assert.deepEqual(await controller.actions.project.close(opening.id), { closed: false });
		const afterCancel = automation.getSnapshot();
		assert.equal(prompts, 1);
		assert.deepEqual(clipboardProject(controller.project), opening);
		assertPcmChannelsEqual(await readCustodyPcm(environment.controllerStore, source), [samples], 'retained signed-zero PCM');
		assert.equal((await controller.actions.project.close(opening.id)).closed, true);
		assert.equal(prompts, 2);
		assert.notEqual(controller.project?.id, opening.id);
		assert.equal(automation.getSnapshot().mode, 'read');
		assert.deepEqual(afterCancel, armed);
	} finally {
		await controller.dispose();
		await environment.close();
		await sender.close();
	}
});

for (const entryPoint of ['named', 'generic'] as const) test(`only an available ${entryPoint} undo or redo clears the armed automation lane`, async () => {
	const environment = await createEnvironment();
	const controller = createSoundscaperAudioEditorController(environment);
	const project = createSoundscaperProject({ id: `automation-history-${entryPoint}`, title: 'Before editing',
		tracks: [{ id: 'voice', type: 'audio' }], automationLanes: [{
			id: 'voice-gain', address: { kind: 'strip', strip: { kind: 'track', id: 'voice' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'initial', position: 0, value: 0.5 }], segments: [],
		}],
	});
	const travel = (operation: 'undo' | 'redo') => entryPoint === 'named'
		? controller.actions.edit[operation]() : controller.actions.edit.execute(operation);
	try {
		await controller.ready;
		await controller.actions.project.open(project);
		const automation = controller.actions.audioAutomation;
		for (const operation of ['undo', 'redo'] as const) {
			assert.equal(controller.getSnapshot().history?.[operation === 'undo' ? 'canUndo' : 'canRedo'], false);
			const armed = automation.setMode('touch', 'voice-gain');
			await travel(operation);
			assert.deepEqual(automation.getSnapshot(), armed, operation);
		}
		await controller.actions.edit.commit({ type: 'project/rename', title: 'After editing' });
		assert.equal(controller.getSnapshot().history?.canUndo, true);
		await travel('undo');
		assert.equal(controller.project?.title, 'Before editing');
		assert.equal(automation.getSnapshot().mode, 'read');
		automation.setMode('touch', 'voice-gain');
		await travel('redo');
		assert.equal(controller.project?.title, 'After editing');
		assert.equal(automation.getSnapshot().mode, 'read');
	} finally {
		await controller.dispose();
		await environment.close();
	}
});

test('desktop queue reads remain available after its native mutation authority closes', async context => {
	const environment = await createEnvironment();
	context.after(() => environment.close());
	const mutations: string[] = [];
	let paused = false;
	const unexpected = async (): Promise<never> => { throw new Error('No delivery was requested.'); };
	const bridge: SoundscaperPersistentDeliveryRendererBridge = {
		selectDestination: unexpected, reauthorizeDestination: unexpected, enqueueBatch: unexpected,
		reorder: unexpected, cancel: unexpected, retry: unexpected,
		currentProjectIdentity: async () => null,
		list: async () => ({ paused, entries: [], nextCursor: null }),
		events: async ({ afterSequence }) => ({ events: [], nextSequence: afterSequence, hasMore: false }),
		pause: async () => { mutations.push('pause'); paused = true; },
		resume: async () => { mutations.push('resume'); paused = false; },
	};
	const fileService = createAudioEditorFileService({ bridge: { persistentDelivery: bridge } });
	const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
	const window = Object.assign(new EventTarget(), {
		postMessage() { throw new Error('An empty queue cannot claim a worker port.'); },
	});
	Object.defineProperty(globalThis, 'window', {
		configurable: true, value: window,
	});
	context.after(() => {
		if (prior) Object.defineProperty(globalThis, 'window', prior);
		else Reflect.deleteProperty(globalThis, 'window');
	});
	const controller = createSoundscaperAudioEditorController(environment, { fileService });
	try {
		await controller.ready;
		const queue = controller.actions.export.queue;
		await queue.pause();
		assert.deepEqual(queue.list(), { paused: true, entries: [] });
		controller.beginDisposal();
		assert.deepEqual(queue.list(), { paused: true, entries: [] });
		assert.throws(() => queue.resume(), { code: 'DISPOSED' });
		await controller.dispose();
		assert.deepEqual(mutations, ['pause']);
	} finally {
		await controller.dispose().catch(() => undefined);
	}
});

function useSilentNativeAudio(context: TestContext): void {
	createNodeWebAudioEngineFactory(context);
	const NativeAudioContext = globalThis.AudioContext;
	Object.defineProperty(globalThis, 'AudioContext', { value: class extends NativeAudioContext {
		constructor(options?: AudioContextOptions) {
			const silentOptions = { ...options, sinkId: { type: 'none' } };
			super(silentOptions);
		}
	} });
}

function createEnvironment() {
	return createSoundscaperEditorProjectEnvironment({
		storeOptions: {
			indexedDB: createInstrumentedIndexedDB(),
			preferOpfs: false,
			storageManager: {
				estimate: async () => ({ usage: 0, quota: 1024 * 1024 * 1024 }),
				persisted: async () => true,
				persist: async () => true,
			} as unknown as StorageManager,
		},
	});
}
