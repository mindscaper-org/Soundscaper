import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises'; import { readDesktopPreloadSource } from './helpers/desktop-preload-source.mjs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
	DESKTOP_SMOKE_EXPECTED_BRIDGE,
	FRAMESCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE,
	SOUNDSCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE,
	assertDesktopSmokePayload,
	assertTracktionDesktopSmokePayload,
	packagedExecutableCandidates,
	resolveSmokeArchitecture,
} from '../scripts/lib/desktop-smoke.mjs';
import { FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY } from '../desktop/framescaper-baseline-artifact-smoke.js';

const EXPECTED_BRIDGE = SOUNDSCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE;
const FRAMESCAPER_EXPECTED_BRIDGE = FRAMESCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('desktop smoke pins the complete sorted preload v1 bridge contract', () => {
	assert.equal(Object.isFrozen(DESKTOP_SMOKE_EXPECTED_BRIDGE), true);
	assert.deepEqual(DESKTOP_SMOKE_EXPECTED_BRIDGE, [
		'abortWrite',
		'applyNativeTierControl', 'ara',
		'awaitVideoSourceProbe',
		'beginDesktopVideoCodecOperation',
		'beginVideoSourceProbe',
		'beginWrite',
		'bindNativeAudioSession',
		'blender',
		'calibrateNativeAudioSession',
		'cancelAssistanceModelInstall',
		'cancelDesktopAudioCodecOperation',
		'cancelDesktopVideoCodecOperation',
		'cancelNativeVampAnalyzer',
		'cancelVideoSourceProbe',
		'captureExternalMedia',
		'checkForUpdates',
		'chooseBatchSaveDirectory', 'chooseExternalFfmpeg',
		'chooseFiles',
		'chooseLinkedAudioOriginal',
		'chooseLinkedVideoOriginal',
		'chooseSaveTarget',
		'chooseSesxMediaFolder', 'chooseTemporaryDataFolder',
		'clearExternalFfmpeg',
		'clearNativePluginQuarantine',
		'closeDesktopVideoCodecInput',
		'closeNativeAudioSession',
		'closeNativePluginInstance',
		'closeNativePluginVendorUi',
		'collectAssistanceModelGarbage',
		'configureNativeVampAnalyzer', 'confirmProjectSave', 'cpuProfiler',
		'deleteDesktopVideoCodecOperation',
		'describeNativeAudioBackend',
		'editText',
		'executeDesktopVideoCodecOperation',
		'finishNativeVampAnalyzer',
		'finishWrite',
		'getDesktopAudioCodecCapabilities',
		'getDesktopVideoExportCapabilities',
		'getEnvironment',
		'getExternalFfmpegStatus',
		'installAssistanceModel',
		'installExternalFfmpeg',
		'installPreseededAssistanceModel',
		'instantiateNativePlugin',
		'listAssistanceModelNotices',
		'listAssistanceModels',
		'listNativePlugins',
		'listNativeVampAnalyzers',
		'loadLinkedAudioOriginal',
		'loadLinkedVideoOriginal',
		'localAssistance',
		'nativeAudioHelperAvailability',
		'nativeAudioSessionStatus',
		'nativePluginAvailability', 'nativePluginScanProgress',
		'nativeServices',
		'onAssistanceInstallProgress',
		'onCloseRequested',
		'onMcpRequest',
		'onMenuCommand',
		'onOpenProject',
		'onWindowStateChanged',
		'openAudiocomAuthorization', 'openAudiocomLink', 'openExternal',
		'openFreesoundAuthorization',
		'openNativeAudioSession',
		'openNativePluginVendorUi',
		'patchFinalPrefix',
		'persistNativePluginState',
		'planBatchSaveOutputs', 'prepareBatchSaveTarget', 'prepareOriginalOverwrite',
		'probeHelperAvailability',
		'pushNativeVampAnalyzerPcm',
		'readDesktopVideoCodecOutput',
		'readMcpStatus',
		'readNativeTierControls',
		'reconcileAssistanceModels',
		'reconcileLinkedOriginals',
		'reconcileLinkedVideoOriginals',
		'releaseBatchSaveDirectory', 'releaseLinkedOriginal',
		'releaseLinkedVideoOriginal',
		'releaseOriginalFile',
		'releaseRead',
		'releaseSaveTarget',
		'releaseSesxSession',
		'relocateAssistanceModels', 'rememberProjectFile',
		'removeAssistanceModel',
		'reportNativeAudioSessionLoss',
		'reportNativeAudioSessionTransfer',
		'rescanExternalFfmpeg',
		'resolveExternalMedia',
		'resolveSesxMedia',
		'respondMcpRequest',
		'respondToClose',
		'restoreNativePluginState', 'restoreProjectFile',
		'runDesktopAudioCodecOperation', 'runDesktopAudioCodecStreamCommand',
		'runNativePluginOffline',
		'runWindowAction',
		'scanNativePlugins', 'scapeFiles',
		'selectNativePluginInstallation',
		'setLocale',
		'setNativeAudioHelperEnabled',
		'setNativePluginBypassed',
		'setNativePluginConsent',
		'setNativePluginInstallationAllowed',
		'signalReady',
		'startMcp',
		'startNativeVampAnalyzer',
		'statDesktopVideoCodecOutput',
		'stopMcp', 'temporaryDataStatus', 'updatePreferences',
		'writeChunk',
		'writeDesktopVideoCodecInput',
	]);
});

test('desktop smoke bridge inventory equals the sandbox preload surface', async () => {
	const source = await readDesktopPreloadSource();
	const { bridge, framescaperBridge } = evaluatePreload(source);
	assert.deepEqual(Object.keys(bridge).sort(), DESKTOP_SMOKE_EXPECTED_BRIDGE);
	assert.equal(Object.isFrozen(FRAMESCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE), true);
	assert.deepEqual(Object.keys(framescaperBridge).sort(), FRAMESCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE);
	assert.equal(Object.hasOwn(framescaperBridge, 'persistentDelivery'), false);
	assert.deepEqual(FRAMESCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE, [
		...DESKTOP_SMOKE_EXPECTED_BRIDGE.filter((name) => ![
			'blender',
			'onMcpRequest', 'readMcpStatus', 'respondMcpRequest', 'startMcp', 'stopMcp',
			'openFreesoundAuthorization', 'openAudiocomAuthorization', 'openAudiocomLink',
		].includes(name)),
		'projectLibrary',
	].sort());
});

test('Soundscaper exposes the scoped Tracktion desktop bridge', async () => {
	const exposed = new Map();
	const calls = [];
	const listeners = new Map();
	const source = await readFile(resolve(ROOT, 'desktop/tracktion-preload.cjs'), 'utf8');
	vm.runInNewContext(source, {
		require(module) {
			assert.equal(module, 'electron');
			return {
				contextBridge: { exposeInMainWorld: (name, bridge) => exposed.set(name, bridge) },
				ipcRenderer: {
					invoke(channel, command) {
						calls.push([channel, command]);
						return Promise.resolve('reply');
					},
					on: (channel, receive) => listeners.set(channel, receive),
					removeListener(channel, receive) {
						assert.equal(listeners.get(channel), receive);
						listeners.delete(channel);
					},
				},
			};
		},
	});
	assert.deepEqual([...exposed.keys()], ['soundscaperTracktionVamp', 'soundscaperTracktion']);
	const bridge = exposed.get('soundscaperTracktion');
	assert.equal(Object.isFrozen(bridge), true);
	assert.deepEqual(Object.keys(bridge), [
		'request', 'checkSavedPlaybackEffects', 'effectAuthoring',
		'beginPlaybackArchive', 'writePlaybackArchive', 'finishPlaybackArchive', 'abortPlaybackArchive',
		'beginRenderArchive', 'writeRenderArchive', 'finishRenderArchive', 'abortRenderArchive',
		'readRenderFile', 'releaseRenderFile',
		'openCapture', 'midiAudition', 'readCapture', 'closeCapture', 'onProjectLost',
	]);
	const command = { kind: 'create', sampleRate: 48_000 };
	const archive = new Uint8Array([1, 2, 3]).buffer;
	const playback = { maximumBytes: 72_000_000, playbackRate: 1.25 };
	const playbackChunk = { writeId: 'write-1', offset: 0, bytes: new Uint8Array(archive) };
	const render = { maximumBytes: 72_000_000, start: 0, end: 100 };
	const renderChunk = { writeId: 'write-2', offset: 0, bytes: new Uint8Array(archive) };
	const renderRead = { id: 'file-1', offset: 44, length: 64 };
	const capture = { id: 'capture-1', sampleRate: 48_000, channelCount: 2 };
	const audition = { waveform: 'triangle', sampleRate: 48_000, pitch: 69, bend: 0, left: 1, right: 1 };
	const read = { id: capture.id, frames: 512 };
	assert.equal(await bridge.request(command), 'reply');
	assert.equal(await bridge.beginPlaybackArchive(playback), 'reply');
	assert.equal(await bridge.writePlaybackArchive(playbackChunk), 'reply');
	assert.equal(await bridge.finishPlaybackArchive(playbackChunk.writeId), 'reply');
	assert.equal(await bridge.abortPlaybackArchive(playbackChunk.writeId), 'reply');
	assert.equal(await bridge.beginRenderArchive(render), 'reply');
	assert.equal(await bridge.writeRenderArchive(renderChunk), 'reply');
	assert.equal(await bridge.finishRenderArchive(renderChunk.writeId), 'reply');
	assert.equal(await bridge.abortRenderArchive(renderChunk.writeId), 'reply');
	assert.equal(await bridge.readRenderFile(renderRead), 'reply');
	assert.equal(await bridge.releaseRenderFile(renderRead.id), 'reply');
	assert.equal(await bridge.openCapture(capture), 'reply');
	assert.equal(await bridge.midiAudition(null), 'reply');
	assert.equal(await bridge.midiAudition(audition), 'reply');
	assert.equal(await bridge.readCapture(read), 'reply');
	assert.equal(await bridge.closeCapture(capture.id), 'reply');
	assert.deepEqual(structuredClone(calls), [
		['soundscaper-tracktion:project-request', command],
		['soundscaper-tracktion:playback-archive:begin', playback],
		['soundscaper-tracktion:playback-archive:write', playbackChunk],
		['soundscaper-tracktion:playback-archive:finish', playbackChunk.writeId],
		['soundscaper-tracktion:playback-archive:abort', playbackChunk.writeId],
		['soundscaper-tracktion:render-archive:begin', render],
		['soundscaper-tracktion:render-archive:write', renderChunk],
		['soundscaper-tracktion:render-archive:finish', renderChunk.writeId],
		['soundscaper-tracktion:render-archive:abort', renderChunk.writeId],
		['soundscaper-tracktion:render-file:read', renderRead],
		['soundscaper-tracktion:render-file:release', renderRead.id],
		['soundscaper-tracktion:open-capture', capture],
		['soundscaper-tracktion:midi-audition', null],
		['soundscaper-tracktion:midi-audition', audition],
		['soundscaper-tracktion:read-capture', read],
		['soundscaper-tracktion:close-capture', capture.id],
	]);
	const notifications = [];
	const unsubscribe = bridge.onProjectLost((...args) => notifications.push(args));
	const lost = listeners.get('soundscaper-tracktion:project-lost');
	assert.equal(typeof lost, 'function');
	lost({ sender: 'not exposed to the document' }, null, 'stopped');
	lost({ sender: 'not exposed to the document' }, 'session', 'stopped');
	assert.deepEqual(notifications, [['session', 'stopped', true]]);
	unsubscribe();
	assert.equal(listeners.size, 0);
});

test('desktop smoke resolves an explicit package architecture independently of the Node host', () => {
	assert.equal(resolveSmokeArchitecture('arm64', 'x64'), 'arm64');
	assert.equal(resolveSmokeArchitecture(undefined, 'arm64'), 'arm64');
	assert.throws(() => resolveSmokeArchitecture('', 'x64'), /Unsupported desktop smoke architecture/u);
	assert.throws(() => resolveSmokeArchitecture('ia32', 'x64'), /Unsupported desktop smoke architecture: ia32/u);

	const candidates = packagedExecutableCandidates({
		arch: 'arm64',
		outputRoot: '/release/desktop',
		platform: 'win32',
		productId: 'soundscaper',
		productName: 'Soundscaper',
	});
	assert.deepEqual(candidates, [
		resolve('/release/desktop', 'win-arm64-unpacked', 'Soundscaper.exe'),
		resolve('/release/desktop', 'win-unpacked', 'Soundscaper.exe'),
	]);
});

test('desktop smoke selects the platform-specific unpacked executable convention', () => {
	const base = {
		arch: 'arm64',
		outputRoot: '/release/desktop',
		productId: 'framescaper',
		productName: 'Framescaper',
	};
	assert.deepEqual(packagedExecutableCandidates({ ...base, platform: 'darwin' }), [
		resolve('/release/desktop', 'mac-arm64', 'Framescaper.app', 'Contents', 'MacOS', 'Framescaper'),
		resolve('/release/desktop', 'mac', 'Framescaper.app', 'Contents', 'MacOS', 'Framescaper'),
	]);
	assert.deepEqual(packagedExecutableCandidates({ ...base, platform: 'linux' }), [
		resolve('/release/desktop', 'linux-arm64-unpacked', 'framescaper'),
		resolve('/release/desktop', 'linux-unpacked', 'framescaper'),
	]);
	assert.throws(
		() => packagedExecutableCandidates({ ...base, platform: 'freebsd' }),
		/Unsupported desktop smoke platform: freebsd/u,
	);
});

test('desktop smoke validates the application-reported platform and target architecture', () => {
	const expected = {
		arch: 'arm64',
		bridge: EXPECTED_BRIDGE,
		platform: 'win32',
		productId: 'soundscaper',
		title: 'Soundscaper',
		url: 'soundscaper-app://bundle/',
	};
	const payload = {
		bridge: [...EXPECTED_BRIDGE],
		desktopChrome: validDesktopChromePayload('win32'),
		environment: { arch: 'arm64', platform: 'win32', version: '1.0.0' },
		hasEditor: true,
		nodeExposed: false,
		saveOwnerReady: true,
		title: 'Soundscaper',
		url: 'soundscaper-app://bundle/',
	};
	assert.doesNotThrow(() => assertDesktopSmokePayload(payload, expected));
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			bridge: [...FRAMESCAPER_EXPECTED_BRIDGE],
		}, expected),
		/bridge surface/u,
		'Framescaper bridge authority must not satisfy the Soundscaper smoke',
	);
	assert.doesNotThrow(() => assertDesktopSmokePayload({
		...payload,
		desktopChrome: { ...payload.desktopChrome, fileAccessKey: 'Alt+D' },
	}, expected));
	assert.throws(
		() => assertDesktopSmokePayload({ ...payload, environment: undefined }, expected),
		/target platform/u,
	);
	assert.throws(
		() => assertDesktopSmokePayload({ ...payload, environment: { ...payload.environment, arch: 'x64' } }, expected),
		/target architecture/u,
	);
	assert.throws(
		() => assertDesktopSmokePayload({ ...payload, environment: { ...payload.environment, platform: 'linux' } }, expected),
		/target platform/u,
	);
	assert.throws(
		() => assertDesktopSmokePayload({ ...payload, saveOwnerReady: false }, expected),
		/save owner/u,
	);
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			desktopChrome: { ...payload.desktopChrome, fullBleed: false },
		}, expected),
		/full-bleed/iu,
	);
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			desktopChrome: { ...payload.desktopChrome, fileAccessKey: null },
		}, expected),
		/access key/iu,
	);
});

test('desktop smoke validates the closed Framescaper baseline UI, preload, and main readback witness', () => {
	const expected = {
		arch: 'arm64',
		bridge: FRAMESCAPER_EXPECTED_BRIDGE,
		platform: 'darwin',
		productId: 'framescaper',
		title: 'Framescaper',
		url: 'framescaper-app://bundle/',
	};
	const payload = validFramescaperBaselinePayload();
	assert.doesNotThrow(() => assertDesktopSmokePayload(payload, expected));
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			bridge: [...SOUNDSCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE],
		}, expected),
		/bridge surface/u,
		'Soundscaper bridge authority must not satisfy the Framescaper smoke',
	);
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			framescaperBaseline: {
				...payload.framescaperBaseline,
				main: {
					...payload.framescaperBaseline.main,
					project: { ...payload.framescaperBaseline.main.project, sha256: 'cd'.repeat(32) },
				},
			},
		}, expected),
		/baseline.*match|readback/iu,
	);
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			framescaperBaseline: {
				...payload.framescaperBaseline,
				main: {
					...payload.framescaperBaseline.main,
					project: { ...payload.framescaperBaseline.main.project, metadataFile: 'private/file.json' },
				},
			},
		}, expected),
		/unsupported fields|closed/iu,
	);
	assert.throws(
		() => assertDesktopSmokePayload({
			...payload,
			framescaperCapture: {
				...payload.framescaperCapture,
				teardown: { retired: true, retiredAgain: true },
			},
		}, expected),
		/retired.*exactly once|teardown/iu,
	);
});

test('packaged desktop smoke isolates Chromium and project files', async () => {
	const source = await readFile(resolve(ROOT, 'scripts/desktop-smoke.mjs'), 'utf8');
	assert.match(source, /bridge: FRAMESCAPER_DESKTOP_SMOKE_EXPECTED_BRIDGE/u);
	assert.match(source, /assertTracktionDesktopSmokePayload\(payload/u);
	assert.match(source, /--user-data-dir=\$\{profile\}/u);
	assert.match(source, /--soundscaper-smoke-app-data=\$\{[^}]+\}/u);
	assert.match(source, /productId:\s*PRODUCT_ID/u);
});

test('Tracktion package smoke requires a native Edit and the requested target', () => {
	const expected = { platform: 'linux', arch: 'arm64' };
	const result = { ...expected, url: 'soundscaper-tracktion-app://bundle/index.html',
		title: 'Soundscaper', savedNativeEdit: true, existingEditor: true };
	assert.doesNotThrow(() => assertTracktionDesktopSmokePayload(result, expected));
	assert.throws(() => assertTracktionDesktopSmokePayload({ ...result, arch: 'x64' }, expected), /unexpected target/u);
	assert.throws(() => assertTracktionDesktopSmokePayload({ ...result, savedNativeEdit: false }, expected), /native Edit/u);
	assert.throws(() => assertTracktionDesktopSmokePayload({ ...result, existingEditor: false }, expected), /Soundscaper workspace/u);
});

function evaluatePreload(source, argv = ['electron']) {
	let bridge;
	let framescaperBridge;
	const context = vm.createContext({
		ArrayBuffer, Object, Promise, RangeError, Reflect, String, TypeError, Uint8Array, URL,
		structuredClone,
		window: { addEventListener: () => {}, postMessage: () => {} },
		require: () => ({
			contextBridge: {
				exposeInMainWorld(name, value) {
					if (name === 'scapeDesktop') bridge = value.v1;
					if (name === 'framescaperDesktop') framescaperBridge = value.v1;
				},
			},
			ipcRenderer: {
				invoke: () => Promise.resolve(),
				on: () => {},
				postMessage: () => {},
				removeListener: () => {},
				send: () => {},
			},
		}),
	});
	const runPreload = vm.compileFunction(source, ['process'], { parsingContext: context });
	runPreload({ argv });
	return { bridge, framescaperBridge };
}

function validFramescaperBaselinePayload() {
	const project = {
		projectId: 'framescaper-artifact-baseline',
		title: 'Untitled project',
		schemaFamily: 'framescaper',
		schemaVersion: FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY.schemaVersion,
		projectRevision: 0,
		metadataRevision: 1,
		byteLength: 4_096,
		sha256: 'ab'.repeat(32),
		bodyCount: 0,
	};
	return {
		bridge: [...FRAMESCAPER_EXPECTED_BRIDGE],
		desktopChrome: validDesktopChromePayload('darwin'),
		environment: { arch: 'arm64', platform: 'darwin', version: '1.0.0' },
		hasEditor: true,
		nodeExposed: false,
		saveOwnerReady: true,
		title: 'Framescaper',
		url: 'framescaper-app://bundle/',
		framescaperBaseline: {
			preloadBridge: [
				'abortPublication', 'beginPublication', 'checkProjectWriteFence',
				'claimProjectWriteFence', 'connect', 'deleteProject', 'duplicateProject',
				'finishPublication', 'handshakeState', 'listProjects', 'readBodyChunk', 'readProjectBundle',
				'writePublicationChunk',
			],
			handshake: {
				kind: 'framescaper-project-library-handshake',
				version: 1,
				owner: 'framescaper',
				schemaFamily: 'framescaper',
				schemaVersion: FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY.schemaVersion,
				scapeFormatVersions: [1],
				attachedScapeFormatVersion: 1,
				storageDatabaseName: FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY.storageDatabaseName,
				desktopLibrarySchemaVersion: FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY.desktopLibrarySchemaVersion,
				desktopDatabaseUserVersion: FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY.desktopDatabaseUserVersion,
				desktopLibraryScope: [...FRAMESCAPER_BASELINE_ARTIFACT_LIBRARY_IDENTITY.desktopLibraryScope],
			},
			ui: { projectId: project.projectId, title: project.title, trackCount: 1, clipCount: 0 },
			project,
			main: {
				host: {
					product: 'framescaper', closed: false, fenced: false, activePublication: false,
				},
				project: { ...project },
			},
		},
		framescaperCapture: {
			preloadBridge: ['grant', 'listSources', 'status', 'teardown'],
			status: {
				version: 1,
				available: true,
				unavailableReason: null,
				selectionMode: 'system-picker',
				systemAudio: 'unavailable',
				sourceLimit: 64,
				sourceListTtlMs: 300_000,
				grantTtlMs: 15_000,
			},
			grant: {
				generation: 1,
				expiresAtMs: 1_015_000,
				roles: ['camera', 'microphone'],
				opaqueId: true,
			},
			teardown: { retired: true, retiredAgain: false },
		},
	};
}

function validDesktopChromePayload(platform) {
	return {
		documentDesktop: true,
		shellDesktop: true,
		fullBleed: true,
		customHeader: true,
		titlebarDraggable: true,
		controlsNoDrag: true,
		controlsVisible: true,
		maximizeEnabled: true,
		controlOrder: ['fullscreen', 'minimize', 'maximize', 'quit'],
		fileAccessKey: platform === 'darwin' ? null : 'Alt+F',
	};
}
