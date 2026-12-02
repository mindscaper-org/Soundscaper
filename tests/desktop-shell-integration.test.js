import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDesktopPreloadSource } from './helpers/desktop-preload-source.mjs';
import test from 'node:test';
import vm from 'node:vm';

import { desktopStartupOptionArguments, resolveDesktopProjectLibraryAppData } from '../desktop/application-lifecycle.ts';
import { PendingProjectQueue, createPendingProjectDelivery, extractAup4Paths, extractProjectPaths } from '../desktop/file-associations.js';
import {
	acceptsFile,
	mimeTypeForPath,
	validateDeclaredSize,
	validateSaveChoice,
} from '../desktop/validation.js';
import { MAX_DESKTOP_SAVE_BYTES, MAX_SAVE_BYTES } from '../desktop/constants.js';

test('file association arguments accept only unique Scape and Audacity project paths', () => {
	const paths = extractProjectPaths(
		['electron', '--inspect', 'old.aup3', 'demo.aup4', 'movie.scape', 'track.wav', 'old.aup3'],
		'/projects',
	);
	assert.deepEqual(paths, ['/projects/old.aup3', '/projects/demo.aup4', '/projects/movie.scape']);
	assert.deepEqual(extractAup4Paths(['old.aup3', 'movie.scape'], '/projects'), ['/projects/old.aup3', '/projects/movie.scape']);
});

test('desktop launch opens a relative project whose name starts with a dash after the option terminator', async t => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-launch-option-terminator-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const filename = '-first-pass.sscape';
	const project = join(directory, filename);
	await writeFile(project, 'project bytes');
	const paths = extractProjectPaths(['soundscaper', '--switch.sscape', '--', filename], directory);
	assert.deepEqual(paths, [project]);
	assert.equal(await readFile(paths[0], 'utf8'), 'project bytes');
});

test('a project filename after the option terminator does not activate nightly startup options', async t => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-launch-option-filename-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const filename = '--soundscaper-nightly-tests-base-url=project.sscape';
	const project = join(directory, filename);
	const library = join(directory, 'library');
	const argv = ['soundscaper', '--lang=en', '--', filename];
	await writeFile(project, 'project bytes');

	const optionArgv = desktopStartupOptionArguments(argv);
	assert.deepEqual(optionArgv, ['soundscaper', '--lang=en']);
	assert.equal(resolveDesktopProjectLibraryAppData({ applicationDataPath: library, argv: optionArgv }), library);
	const paths = extractProjectPaths(argv, directory);
	assert.deepEqual(paths, [project]);
	assert.equal(await readFile(paths[0], 'utf8'), 'project bytes');
});

test('desktop launch follows symlink traversal when a relative project path contains a parent segment', {
	skip: process.platform === 'win32',
}, async t => {
	const directory = await mkdtemp(join(tmpdir(), 'scape-launch-symlink-parent-'));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const working = join(directory, 'working');
	const media = join(directory, 'media');
	await mkdir(working);
	await mkdir(join(media, 'clips'), { recursive: true });
	await symlink(join(media, 'clips'), join(working, 'shared'), 'dir');
	await writeFile(join(working, 'edit.sscape'), 'unrelated project');
	await writeFile(join(media, 'edit.sscape'), 'selected project');
	await symlink('edit.sscape', join(media, 'alias.sscape'), 'file');
	assert.deepEqual(extractProjectPaths(['soundscaper', 'edit.sscape', './edit.sscape'], working), [join(working, 'edit.sscape')]);

	const paths = extractProjectPaths(['soundscaper', 'shared/../edit.sscape'], working);
	assert.equal(paths.length, 1);
	assert.equal(await readFile(paths[0], 'utf8'), 'selected project');
	const [alias] = extractProjectPaths(['soundscaper', 'shared/../alias.sscape'], working);
	const [unreachable] = extractProjectPaths(['soundscaper', 'missing/../edit.sscape'], working);
	const delivered = [], errors = [];
	const delivery = createPendingProjectDelivery({
		isReady: () => true, currentOwner: () => ({}), isOwnerCurrent: () => true,
		async register(path) { return { path, content: await readFile(path, 'utf8') }; },
		send: descriptor => { delivered.push(descriptor); return true; },
		reportError: error => { errors.push(error); },
	});
	assert.equal(await delivery(unreachable), true);
	assert.equal(await delivery(paths[0]), true);
	assert.equal(await delivery(alias), true);
	assert.deepEqual(errors.map(error => error.code), ['ENOENT']);
	const physicalDirectory = await realpath(media);
	assert.deepEqual(delivered, ['edit.sscape', 'alias.sscape'].map(name => ({ path: join(physicalDirectory, name), content: 'selected project' })));
});

test('pending project dispatch stays serial and retries its visible head for a replacement renderer', async () => {
	const firstAttempt = Promise.withResolvers();
	const continueFirstAttempt = Promise.withResolvers();
	const attempts = [];
	const delivered = [];
	const deliver = async (filePath) => {
		attempts.push(filePath);
		if (attempts.length === 1) {
			firstAttempt.resolve();
			await continueFirstAttempt.promise;
			return false;
		}
		delivered.push(filePath);
		return true;
	};
	const queue = new PendingProjectQueue(deliver);
	assert.equal(queue.enqueue('/projects/a.scape'), true);
	const firstDispatch = queue.dispatch();
	await firstAttempt.promise;
	assert.equal(queue.enqueue('/projects/a.scape'), false, 'the in-flight head remains deduplicated');
	assert.equal(queue.enqueue('/projects/b.scape'), true);
	const replacementDispatch = queue.dispatch();
	continueFirstAttempt.resolve();
	await Promise.all([firstDispatch, replacementDispatch]);

	assert.deepEqual(attempts, ['/projects/a.scape', '/projects/a.scape', '/projects/b.scape']);
	assert.deepEqual(delivered, ['/projects/a.scape', '/projects/b.scape']);
});

test('native file filters cover the editor import and export formats', () => {
	assert.equal(acceptsFile('project', '/tmp/session.AUP3'), true);
	assert.equal(acceptsFile('project', '/tmp/session.AUP4'), true);
	assert.equal(acceptsFile('audio', '/tmp/session.AUP3'), false);
	assert.equal(acceptsFile('media', '/tmp/session.AUP3'), false);
	assert.equal(acceptsFile('audio', '/tmp/take.wv'), true);
	assert.equal(acceptsFile('audio', '/tmp/large-master.rf64'), true);
	assert.equal(acceptsFile('media', '/tmp/master.BW64'), true);
	assert.equal(mimeTypeForPath('/tmp/large-master.rf64'), 'audio/rf64');
	assert.equal(mimeTypeForPath('/tmp/master.bw64'), 'audio/bw64');
	assert.equal(acceptsFile('media', '/tmp/captions.srt'), true);
	assert.equal(acceptsFile('media', '/tmp/labels.TXT'), true);
	assert.equal(acceptsFile('labels', '/tmp/captions.vtt'), true);
	assert.equal(acceptsFile('media', '/tmp/album.CUE'), true);
	assert.equal(mimeTypeForPath('/tmp/album.cue'), 'application/x-cue');
	assert.equal(acceptsFile('labels', '/tmp/captions.csv'), false);
	assert.equal(validateSaveChoice({ purpose: 'audio', suggestedName: 'stems.zip' }).suggestedName, 'stems.zip');
	const stemArchive = validateSaveChoice({ purpose: 'audio', suggestedName: 'stems.7z' });
	assert.equal(stemArchive.suggestedName, 'stems.7z');
	assert.equal(stemArchive.filters[0].extensions.includes('7z'), true);
	assert.equal(mimeTypeForPath('/tmp/stems.7z'), 'application/x-7z-compressed');
	assert.equal(validateSaveChoice({ purpose: 'project', suggestedName: 'session' }).suggestedName, 'session.sscape');
	assert.equal(validateSaveChoice({ purpose: 'aup4', suggestedName: 'session' }).suggestedName, 'session.aup4');
	assert.equal(validateSaveChoice({ purpose: 'audio', suggestedName: 'custom.caf' }).filters.at(-1).extensions[0], '*');
	assert.equal(validateSaveChoice({ purpose: 'labels', suggestedName: 'captions.srt' }).suggestedName, 'captions.srt');
	assert.equal(validateSaveChoice({ purpose: 'macro', suggestedName: 'cleanup' }).suggestedName, 'cleanup.txt');
});

test('desktop save declarations accept every safe integer byte length', () => {
	assert.equal(MAX_SAVE_BYTES, Number.MAX_SAFE_INTEGER);
	assert.equal(validateDeclaredSize(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
	assert.throws(() => validateDeclaredSize(Number.MAX_SAFE_INTEGER + 1), /Invalid save size/u);
	assert.throws(() => validateDeclaredSize(BigInt(Number.MAX_SAFE_INTEGER)), /Invalid save size/u);
});

test('sandbox preload exposes only the versioned narrow bridge', async () => {
	const calls = [];
	const exposed = new Map();
	const ipcRenderer = {
		invoke: (channel, value) => {
			calls.push({ method: 'invoke', channel, value });
			return Promise.resolve(channel === 'soundscaper:v1:save:release-target' ? true : null);
		},
		send: (channel, value) => calls.push({ method: 'send', channel, value }),
		on: () => {},
		removeListener: () => {},
	};
	const source = await readDesktopPreloadSource();
	vm.runInNewContext(source, {
		ArrayBuffer,
		Object,
		Promise,
		RangeError,
		String,
		TypeError,
		Uint8Array,
		URL,
		require: (specifier) => {
			assert.equal(specifier, 'electron');
			return {
				contextBridge: { exposeInMainWorld: (name, value) => { exposed.set(name, value); } },
				ipcRenderer,
			};
		},
	});
	assert.deepEqual([...exposed.keys()], ['scapeDesktop', 'soundscaperDesktop', 'framescaperDesktop']);
	assert.equal(exposed.get('scapeDesktop'), exposed.get('soundscaperDesktop'));
	assert.notEqual(exposed.get('scapeDesktop'), exposed.get('framescaperDesktop'));
	const bridge = exposed.get('scapeDesktop');
	const baseFields = [
		'chooseBatchSaveDirectory', 'planBatchSaveOutputs', 'prepareBatchSaveTarget', 'releaseBatchSaveDirectory',
		'rememberProjectFile', 'restoreProjectFile', 'scapeFiles', 'temporaryDataStatus', 'chooseTemporaryDataFolder', 'confirmProjectSave',
		'updatePreferences',
		'captureExternalMedia', 'resolveExternalMedia', 'prepareOriginalOverwrite', 'releaseOriginalFile',
		'abortWrite', 'applyNativeTierControl', 'ara', 'awaitVideoSourceProbe', 'beginDesktopVideoCodecOperation', 'beginVideoSourceProbe', 'beginWrite', 'bindNativeAudioSession', 'calibrateNativeAudioSession',
			'cancelAssistanceModelInstall', 'cancelDesktopAudioCodecOperation', 'cancelDesktopVideoCodecOperation', 'cancelNativeVampAnalyzer', 'cancelVideoSourceProbe',
		'checkForUpdates', 'chooseExternalFfmpeg', 'chooseFiles', 'chooseLinkedAudioOriginal', 'chooseLinkedVideoOriginal', 'chooseSaveTarget', 'chooseSesxMediaFolder', 'clearExternalFfmpeg', 'clearNativePluginQuarantine', 'closeDesktopVideoCodecInput', 'closeNativeAudioSession', 'closeNativePluginInstance', 'closeNativePluginVendorUi',
			'configureNativeVampAnalyzer', 'deleteDesktopVideoCodecOperation', 'describeNativeAudioBackend', 'editText', 'executeDesktopVideoCodecOperation', 'finishNativeVampAnalyzer', 'finishWrite',
		'getDesktopAudioCodecCapabilities', 'getDesktopVideoExportCapabilities', 'getEnvironment', 'getExternalFfmpegStatus', 'installAssistanceModel', 'installExternalFfmpeg', 'installPreseededAssistanceModel', 'instantiateNativePlugin', 'listAssistanceModelNotices', 'listAssistanceModels', 'listNativePlugins', 'listNativeVampAnalyzers', 'loadLinkedAudioOriginal', 'loadLinkedVideoOriginal', 'localAssistance', 'nativeAudioHelperAvailability', 'nativeAudioSessionStatus', 'nativePluginAvailability', 'nativePluginScanProgress', 'nativeServices', 'onAssistanceInstallProgress', 'onCloseRequested',
		'onMenuCommand', 'onOpenProject', 'onWindowStateChanged', 'openExternal', 'openNativeAudioSession', 'openNativePluginVendorUi', 'patchFinalPrefix', 'persistNativePluginState', 'probeHelperAvailability', 'pushNativeVampAnalyzerPcm', 'readDesktopVideoCodecOutput', 'readNativeTierControls',
		'reconcileAssistanceModels', 'reconcileLinkedOriginals', 'reconcileLinkedVideoOriginals', 'releaseLinkedOriginal', 'releaseLinkedVideoOriginal', 'releaseRead', 'releaseSaveTarget', 'releaseSesxSession', 'relocateAssistanceModels', 'removeAssistanceModel', 'reportNativeAudioSessionLoss', 'reportNativeAudioSessionTransfer', 'rescanExternalFfmpeg', 'resolveSesxMedia', 'respondToClose', 'restoreNativePluginState', 'runNativePluginOffline', 'scanNativePlugins', 'selectNativePluginInstallation',
		'collectAssistanceModelGarbage', 'runDesktopAudioCodecOperation', 'runDesktopAudioCodecStreamCommand', 'runWindowAction', 'setLocale', 'setNativeAudioHelperEnabled', 'setNativePluginBypassed', 'setNativePluginConsent', 'setNativePluginInstallationAllowed', 'signalReady', 'startNativeVampAnalyzer', 'statDesktopVideoCodecOutput', 'writeChunk', 'writeDesktopVideoCodecInput',
		].sort();
	baseFields.push('cpuProfiler'); const mcpFields = ['readMcpStatus', 'startMcp', 'stopMcp', 'onMcpRequest', 'respondMcpRequest'];
	const freesoundFields = ['openFreesoundAuthorization', 'openAudiocomAuthorization', 'openAudiocomLink'];
	assert.deepEqual(Object.keys(bridge.v1).sort(), [...baseFields, 'blender', 'persistentDelivery', ...mcpFields, ...freesoundFields].sort());
	const framescaperBridge = exposed.get('framescaperDesktop');
	assert.deepEqual(Object.keys(framescaperBridge.v1).sort(), [...baseFields, 'projectLibrary'].sort());
	assert.equal(Object.isFrozen(framescaperBridge.v1.projectLibrary), true);
	assert.equal(Object.isFrozen(bridge.v1), true);
	bridge.v1.signalReady();
	assert.deepEqual(calls[0], { method: 'send', channel: 'soundscaper:v1:renderer:ready', value: undefined });
	await bridge.v1.editText('copy');
	assert.deepEqual(calls[1], { method: 'invoke', channel: 'soundscaper:v1:text:edit', value: 'copy' });
	await bridge.v1.editText('selectAll');
	assert.deepEqual(calls[2], { method: 'invoke', channel: 'soundscaper:v1:text:edit', value: 'selectAll' });
	assert.throws(() => bridge.v1.editText('select-all'), /Unsupported text edit command/);
	await bridge.v1.beginWrite({ targetId: 'a'.repeat(48), maximumSize: 123 });
	assert.equal(calls[3].method, 'invoke');
	assert.equal(calls[3].channel, 'soundscaper:v1:save:begin');
	assert.deepEqual({ ...calls[3].value }, { targetId: 'a'.repeat(48), maximumSize: 123 });
	await bridge.v1.beginWrite({ targetId: 'a'.repeat(48), maximumSize: MAX_DESKTOP_SAVE_BYTES });
	assert.deepEqual(
		{ ...calls[4].value },
		{ targetId: 'a'.repeat(48), maximumSize: MAX_DESKTOP_SAVE_BYTES },
	);
	await bridge.v1.beginWrite({ targetId: 'a'.repeat(48), maximumSize: MAX_DESKTOP_SAVE_BYTES + 1 });
	assert.deepEqual({ ...calls[5].value }, { targetId: 'a'.repeat(48), maximumSize: MAX_DESKTOP_SAVE_BYTES + 1 }, 'main owns the native warning decision');
	assert.throws(
		() => bridge.v1.beginWrite({ targetId: 'a'.repeat(48), maximumSize: Number.MAX_SAFE_INTEGER + 1 }),
		/non-negative safe integer/iu,
	);
	assert.equal(calls.length, 6, 'unsafe declarations do not cross IPC');
	const authorizeUrl = 'https://freesound.org/apiv2/oauth2/authorize/?client_id=x&response_type=code&state=y&redirect_uri=https%3A%2F%2Fsoundscaper.org%2Fapi%2Ffreesound%2Foauth%2Fcallback';
	await bridge.v1.openFreesoundAuthorization(authorizeUrl);
	assert.deepEqual(calls[6], { method: 'invoke', channel: 'soundscaper:v1:freesound:authorize', value: authorizeUrl });
	assert.throws(() => bridge.v1.openFreesoundAuthorization('https://evil.example/'), /authorization URL/u);
	assert.equal(await bridge.v1.releaseSaveTarget('b'.repeat(48)), true);
	assert.deepEqual(calls[7], { method: 'invoke', channel: 'soundscaper:v1:save:release-target', value: 'b'.repeat(48) });
	assert.throws(() => bridge.v1.releaseSaveTarget('invalid'), /Invalid opaque identifier/u);
	assert.equal(calls.length, 8, 'invalid targets remain inside the preload');
	const audiocomAuthorizeUrl = 'https://api.audio.com/auth/authorize?client_id=x&response_type=code&state=y&scope=all&code_challenge=' + 'a'.repeat(43) + '&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fsoundscaper.org%2Fapi%2Faudiocom%2Foauth%2Fcallback';
	await bridge.v1.openAudiocomAuthorization(audiocomAuthorizeUrl);
	assert.deepEqual(calls[8], { method: 'invoke', channel: 'soundscaper:v1:audiocom:authorize', value: audiocomAuthorizeUrl });
	assert.throws(() => bridge.v1.openAudiocomAuthorization('https://evil.example/'), /authorization URL/u);
	assert.equal(calls.length, 9, 'untrusted authorization URLs remain inside the preload');
	await bridge.v1.openAudiocomLink('https://audio.com/user/audio/field-take');
	assert.deepEqual(calls[9], { method: 'invoke', channel: 'soundscaper:v1:audiocom:link', value: 'https://audio.com/user/audio/field-take' });
	assert.throws(() => bridge.v1.openAudiocomLink('https://evil.example/'), /audio.com link/u);
});
