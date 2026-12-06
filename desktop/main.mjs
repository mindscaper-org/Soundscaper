import { TemporaryProjectStorage, TemporaryProjectStorageUnavailableError } from './project-library-runtime/desktop/temporary-project-storage.js';
import { ProjectLibraryDirectoryInUseError } from './project-library-runtime/desktop/project-library-directory-lock.js';
import { ProjectFileAssociations } from './project-library-runtime/desktop/project-file-associations.js';
import { registerProjectSavingIpc } from './project-library-runtime/desktop/project-saving-main-ipc.js';
import { randomUUID } from 'node:crypto'; import { takeCoverage } from 'node:v8';
import { existsSync } from 'node:fs';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	app,
	BrowserWindow,
	desktopCapturer,
	dialog as electronDialog,
	ipcMain,
	Menu,
	protocol,
	safeStorage, session,
	shell, utilityProcess,
} from 'electron/main';
import {
	APP_ID,
	APP_NAME,
	APP_ORIGIN,
	APP_SCHEME,
	DECLARED_APPLICATION_VERSION, DECLARED_PACKAGE_VERSION,
	FRAMESCAPER_WEB_VCR_ENABLED,
	IPC, MAX_READ_CAPABILITIES_PER_OWNER,
	PRODUCT_ID, RELEASE_CHANNEL,
	SESSION_PARTITION,
	SUPPORTED_LOCALES,
	UPDATE_TAG_PREFIX,
} from './constants.js';
import { configureDesktopStorage } from './project-library-runtime/desktop/desktop-storage-bootstrap.js';
import { DesktopApplicationShutdown, desktopStartupOptionArguments, resolveDesktopProjectLibraryAppData } from './project-library-runtime/desktop/application-lifecycle.js';
import { registerAssistanceSemanticSearchMainIpc } from './project-library-runtime/desktop/assistance-semantic-search-main-ipc.js'; import { registerAssistance } from './assistance-registration.mjs'; import { exitAfterCoverageCheckpoint } from './coverage-checkpoint-exit.mjs';
import { disposeDesktopCaptureSecurity, registerDesktopCaptureSecurity, revokeDesktopCaptureOwner } from './framescaper-capture-registration.mjs';
import { createFramescaperNativeServicesElectronPorts } from './framescaper-native-services-electron-ports.mjs';
import { startFramescaperNativeServicesRegistration } from './framescaper-native-services-registration.mjs';
import { FRAMESCAPER_IMAGE_SEQUENCE_IMPORT_AUTHORITY } from './framescaper-route-authorities.mjs';
import { framescaperWebVcrSmokeTrust } from './framescaper-web-vcr-smoke-plan.js';
import { disposeDesktopNativeTier, registerDesktopNativeTier, revokeDesktopNativeTierOwner } from './native-tier-registration.mjs';
import { registerHostAffordances } from './host-affordances.mjs';
import { loadWindowsManagedPolicy } from './project-library-runtime/desktop/windows-managed-policy.js';
import { enforceManagedIpc, managedFetch, installManagedRequestPolicy } from './project-library-runtime/desktop/managed-network-policy.js';
import { createTrustedDesktopIpc } from './project-library-runtime/desktop/main-trusted-ipc.js';
import { registerCpuProfiler } from './project-library-runtime/desktop/cpu-profile-service.js';
import { registerBlenderIpc } from './project-library-runtime/desktop/blender-ipc.js';
import { registerExternalFfmpegPreferences } from './external-ffmpeg-registration.mjs';
import { registerDesktopCodecProviders } from './desktop-codec-main-integration.mjs';
import { ReadCapabilityStore } from './file-capabilities.js'; import { cleanReadCapabilityDisplayName } from './read-capability-support.js';
import {
	createPendingProjectDelivery, PendingProjectQueue, extractProjectPaths,
	OPENABLE_PROJECT_EXTENSIONS,
} from './file-associations.js';
import { registerRememberedScapeRead, registerSelectedReadCapability } from './read-selection-service.js';
import { registerFileCapabilityIpc } from './main-file-capability-ipc.mjs'; import { SesxMediaSessionStore } from './sesx-media-session.mjs'; import { registerExternalMediaIpc } from './project-library-runtime/desktop/external-media-ipc.js'; import { OriginalFileOverwriteStore } from './project-library-runtime/desktop/original-file-overwrite.js';
import { createProtocolHandler, registerAppScheme } from './protocol.js'; import { createDesktopFreesoundIntegration } from './freesound-integration.js'; import { createDesktopAudiocomIntegration } from './project-library-runtime/desktop/audiocom-integration.js';
import { createDesktopSmokeProbe } from './desktop-smoke.js';
import { createDesktopNightlyTestsWindow } from './nightly-tests-window.mjs';
import { createSoakDebugDialog } from './soak-debug-dialog.mjs'; import { collectSoakDebugProcessMetrics, createSoakDebugMainCoverageCheckpoint, soakDebugProcessMetricsEnabled, SOAK_DEBUG_FLAG } from './soak-debug-process-metrics.mjs';
import { createDesktopLinkedVideoLocatorRuntime } from './linked-video-locator-runtime.js';
import { startDesktopProjectLibraryProductRuntime } from './project-library-product-runtime.js';
import { startSoundscaperDeliveryRegistration } from './soundscaper-delivery-registration.mjs';
import { attachDesktopMainWindowRecovery, DesktopMainWindowClose } from './project-library-runtime/desktop/main-window-recovery.js';
import { registerDesktopNativeTierControls } from './project-library-runtime/desktop/native-tier-controls.js';
import { RendererSaveOwnership } from './renderer-save-owner.js';
import { DesktopRendererOwnershipCleanup } from './renderer-ownership-cleanup.js';
import { AtomicSaveManager, SaveTargetStore } from './save-targets.js'; import { createDesktopSaveSizeWarningConfirmation } from './project-library-runtime/desktop/save-size-warning-dialog.js';
import { DesktopSettingsStore } from './settings.js';
import { createDesktopUpdates } from './update-registration.mjs';
import { configureWindowsApplicationIdentity } from './project-library-runtime/desktop/windows-store-distribution.js';
import {
	desktopWindowOptions, hideNativeWindowButtons, installDesktopApplicationMenu,
	onWindowStateChanged, registerFocusedWindowAccelerators,
	runWindowAction,
} from './window-chrome.mjs';
import {
	assertEditorDocumentUrl, acceptsFile,
	isEditorDocumentUrl,
	validateLocale,
} from './validation.js';
import { prepareHeadlessMacroLaunch } from './project-library-runtime/desktop/headless-macro-launch.js';
import { HEADLESS_MACRO_ARGUMENT } from './project-library-runtime/desktop/headless-macro-ipc.js';
const __dirname = dirname(fileURLToPath(import.meta.url));
const headless = prepareHeadlessMacroLaunch({ app, productId: PRODUCT_ID, argv: process.argv.slice(app.isPackaged ? 1 : 2), cwd: process.cwd(), platform: process.platform });
const desktopSessionPartition = headless ? 'soundscaper-headless-macro' : SESSION_PARTITION;
const startupOptionArguments = headless ? [] : desktopStartupOptionArguments(process.argv);
const SOAK_DEBUG_ENABLED = PRODUCT_ID === 'soundscaper' && soakDebugProcessMetricsEnabled(startupOptionArguments); const dialog = headless?.dialog ?? createSoakDebugDialog(electronDialog, SOAK_DEBUG_ENABLED ? startupOptionArguments : []); const checkpointSoakMainCoverage = createSoakDebugMainCoverageCheckpoint(takeCoverage); const exitWithCoverage = (code) => exitAfterCoverageCheckpoint({ checkpoint: takeCoverage, exit: finishExit, reportError: (error) => console.error('Desktop V8 coverage checkpoint failed:', cleanError(error)) }, code);
const readCapabilities = new ReadCapabilityStore({ confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options), 'loading') });
const saveTargets = new SaveTargetStore(); const originalFiles = new OriginalFileOverwriteStore({ reads: readCapabilities, targets: saveTargets, acceptsFile, cleanDisplayName: cleanReadCapabilityDisplayName, maximumCount: MAX_READ_CAPABILITIES_PER_OWNER });
const saves = new AtomicSaveManager({ targets: saveTargets, confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options)) });
const APPLICATION_VERSION = DECLARED_APPLICATION_VERSION ?? app.getVersion();
if (DECLARED_PACKAGE_VERSION !== null && app.getVersion() !== DECLARED_PACKAGE_VERSION) throw new Error('Packaged application version does not match its selected product release line.');
const rendererSaveOwnership = new RendererSaveOwnership();
let managedPolicy = null; const managedLaunchId = randomUUID();
const { handle, on } = createTrustedDesktopIpc({ beforeInvoke: (channel, args) => { if (managedPolicy) enforceManagedIpc(managedPolicy, channel, args); }, ipcMain, windowFor: () => mainWindow, assertDocumentUrl: assertEditorDocumentUrl });
let mainWindow = null; const sesxMediaSessions = new SesxMediaSessionStore({ readCapabilities, dialog, windowFor: () => mainWindow });
let nightlyTestsWindow = null;
let settings = null, updates = null; let temporaryProjectStorage = null, projectFileAssociations = null;
let blender = null;
let rendererReady = false;
const windowClose = new DesktopMainWindowClose();
let projectLibraryRuntime = null, projectLibraryStartup = null, projectLibraryIpc = null;
let linkedVideoLocators = null, nativeTier = null, nativeServices = null, soundscaperDelivery = null;
let captureSecurity = null, assistance = null, assistanceSemanticSearch = null, externalFfmpegPreferences = null, desktopCodecs = null, freesound = null, audiocom = null;
const rendererOwnershipCleanup = new DesktopRendererOwnershipCleanup({
	revokeBlender: (owner) => blender?.revokeOwner(owner),
	revokeCapture: (owner) => revokeDesktopCaptureOwner(captureSecurity, owner), revokeAssistanceSemanticSearch: (owner) => assistanceSemanticSearch?.revokeOwner(owner),
	revokeDesktopCodecs: (owner) => desktopCodecs?.revokeOwner(owner), revokeSoundscaperDelivery: (owner) => soundscaperDelivery?.revokeOwner(owner),
	revokeNativeServices: (owner) => nativeServices?.revokeOwner(owner),
	revokeNativeTier: (owner) => revokeDesktopNativeTierOwner(nativeTier, owner),
	linkedVideoLocators: () => linkedVideoLocators,
	ownership: rendererSaveOwnership,
	projectLibraryIpc: () => projectLibraryIpc,
	readCapabilities: { async revokeOwner(owner) {
		try { await readCapabilities.revokeOwner(owner); }
		finally { if (pendingOpenProjects.requeueOffers(owner)) await pendingOpenProjects.dispatch(); }
	} }, originalFiles, sesxMediaSessions,
	reportError: (error) => console.error('Desktop renderer ownership cleanup failed:', cleanError(error)),
	saves,
});
const pendingOpenProjects = new PendingProjectQueue(createPendingProjectDelivery({
	isReady: () => rendererReady && mainWindow && !mainWindow.isDestroyed(),
	currentOwner: () => rendererSaveOwnership.currentOwnerFor(mainWindow.webContents),
	isOwnerCurrent: isRendererSaveOwnerCurrent,
	register: (filePath, owner) => registerSelectedReadCapability(readCapabilities, filePath, { owner, purpose: 'project', originalFiles, sd2Files: desktopCodecs?.sd2Files, assertCurrent: () => { if (!isRendererSaveOwnerCurrent(owner)) throw new DOMException('The file picker owner changed.', 'AbortError'); } }),
	release: (id, owner) => readCapabilities.release(id, { owner }),
	onOffer: (id, filePath, owner) => pendingOpenProjects.trackOffer(id, filePath, owner),
	send: (descriptor) => {
		desktopSmokeProbe.observeProjectDescriptor(descriptor, (id) => readCapabilities.get(id));
		return sendToRenderer(IPC.openProject, descriptor);
	},
	reportError: reportPendingProjectError,
}));
const applicationShutdown = new DesktopApplicationShutdown({
	tasks: [
		{ name: 'Blender', run: () => blender?.dispose() },
		{ name: 'desktop codecs', run: () => desktopCodecs?.dispose() }, { name: 'persistent delivery', run: () => soundscaperDelivery?.dispose() },
		{ name: 'external FFmpeg preferences', run: () => externalFfmpegPreferences?.dispose() },
		{ name: 'capture security', run: () => disposeDesktopCaptureSecurity(captureSecurity) },
		{ name: 'native services', run: () => nativeServices?.dispose() },
		{ name: 'project library', run: closeProjectLibraryHost },
		{ name: 'linked-video locators', run: () => linkedVideoLocators?.dispose() },
		{ name: 'native tier', run: () => disposeDesktopNativeTier(nativeTier) },
		{ name: 'assistance semantic search', run: () => assistanceSemanticSearch?.dispose() }, { name: 'assistance', run: () => assistance?.dispose() },
		{ name: 'read capabilities', run: () => readCapabilities.dispose() }, { name: 'original files', run: () => originalFiles.dispose() }, { name: 'SESX media sessions', run: () => sesxMediaSessions.dispose() },
		{ name: 'save sessions', run: () => saves.dispose() },
	],
	exit: exitWithCoverage,
	reportError: (name, error) => {
		console.error(`Desktop ${name} shutdown failed:`, cleanError(error));
	},
});
const desktopSmokeProbe = createDesktopSmokeProbe({
	argv: startupOptionArguments,
	appName: APP_NAME,
	appOrigin: APP_ORIGIN,
	productId: PRODUCT_ID,
	exit: exitApplication,
	projectLibraryEvidence: projectLibrarySmokeEvidence,
	projectLibrarySnapshot: () => projectLibraryRuntime?.snapshot(),
});
app.setName(APP_NAME);
const desktopStorage = configureDesktopStorage({ app, appName: APP_NAME, platform: process.platform, environment: process.env, argv: startupOptionArguments });
app.commandLine.appendSwitch('enable-gpu');
app.enableSandbox();
registerAppScheme(protocol);
app.on('open-file', (event, filePath) => {
	event.preventDefault();
	enqueueProjectPath(filePath);
});
app.on('before-quit', (event) => {
	if (headless?.interrupt()) event.preventDefault();
	else windowClose.beginQuit();
});
app.on('will-quit', (event) => {
	event.preventDefault();
	void exitApplication(0);
});

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	desktopStorage.prepareBeforeReady();
	headless?.register({ handle, on, sendToRenderer, exit: exitApplication });
	app.on('second-instance', (_event, argv, workingDirectory) => {
		if (headless) return;
		for (const filePath of extractProjectPaths(argv, workingDirectory)) enqueueProjectPath(filePath);
		if (mainWindow && !mainWindow.isDestroyed()) {
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
		}
	});
	for (const filePath of extractProjectPaths(process.argv, process.cwd())) enqueueProjectPath(filePath);
	void startApplication().catch(async (error) => {
		console.error('Soundscaper desktop failed to start:', cleanError(error));
		if (!headless && (error instanceof TemporaryProjectStorageUnavailableError || error instanceof ProjectLibraryDirectoryInUseError)) electronDialog.showErrorBox('Temporary project data is unavailable', cleanError(error));
		await exitApplication(1);
	});
}

async function startApplication() {
	await desktopStorage.migrate(); await app.whenReady(); if (await desktopSmokeProbe.professionalNativeUtilitySmoke({ argv: startupOptionArguments, packaged: app.isPackaged, productId: PRODUCT_ID, userDataPath: app.getPath('userData'), nativePayloadLocation: Object.freeze({ applicationRoot: dirname(__dirname), packaged: app.isPackaged, resourcesPath: process.resourcesPath, platform: process.platform, arch: process.arch }), utilityProcess, helperPath: resolve(__dirname, 'soundscaper-professional-native-utility-smoke-helper.js'), log: console.log })) { await exitApplication(0); return; }
	linkedVideoLocators = createDesktopLinkedVideoLocatorRuntime({ readCapabilities, registryPath: resolve(desktopStorage.dataRoot, 'linked-video-locators-project-v1.json'), confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options), 'linking') });
	await linkedVideoLocators.ready();
	if (applicationShutdown.requested) return;
	temporaryProjectStorage = new TemporaryProjectStorage(resolve(desktopStorage.configRoot, 'temporary-project-storage.json'), resolveDesktopProjectLibraryAppData({ applicationDataPath: desktopStorage.projectLibraryAppData, argv: startupOptionArguments }), APP_NAME);
	const temporaryProjectAppData = await temporaryProjectStorage.prepare((error) => {
		if (headless) throw error;
		electronDialog.showErrorBox('The temporary data folder could not be moved',
			`Your project library is still in its current folder. Choose a different temporary data folder in Preferences.\n\n${cleanError(error.cause ?? error)}`);
	});
	projectFileAssociations = new ProjectFileAssociations(resolve(desktopStorage.configRoot, 'project-file-associations.json'), originalFiles); await projectFileAssociations.load();
	const libraryStartup = startDesktopProjectLibraryProductRuntime({
		productId: PRODUCT_ID, confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation((options) => dialog.showMessageBox(options)),
		appDataPath: resolveDesktopProjectLibraryAppData({
			applicationDataPath: temporaryProjectAppData,
			argv: startupOptionArguments,
		}),
		processId: process.pid,
		instanceId: randomUUID(),
		leaseTestControl: desktopSmokeProbe.projectLibraryLeaseTestControl(),
		onLeaseLost: (error) => {
			console.error('Shared desktop project library lease was lost:', cleanError(error));
			void exitApplication(1);
		},
	});
	projectLibraryStartup = libraryStartup;
	try {
		projectLibraryRuntime = await libraryStartup;
	} finally {
		if (projectLibraryStartup === libraryStartup) projectLibraryStartup = null;
	}
	if (applicationShutdown.requested) return;
	configureWindowsApplicationIdentity({ platform: process.platform, windowsStore: process.windowsStore, appId: APP_ID, setAppUserModelId: (identity) => app.setAppUserModelId(identity) });
	const resources = resourceRoots();
	managedPolicy = await loadWindowsManagedPolicy({ productId: PRODUCT_ID });
	settings = new DesktopSettingsStore(resolve(desktopStorage.configRoot, 'desktop-settings.json'));
	await settings.load([app.getLocale(), ...app.getPreferredSystemLanguages()], managedPolicy.desktopPreferences);
	if (applicationShutdown.requested) return;
	nativeServices = await startFramescaperNativeServicesRegistration({
		productId: PRODUCT_ID, userDataPath: desktopStorage.stateRoot, dataDataPath: desktopStorage.dataRoot, cacheDataPath: desktopStorage.cacheRoot, renderInputDataPath: desktopStorage.renderInputRoot, instanceId: randomUUID(),
		processId: process.pid, settings,
		projectAuthority: projectLibraryRuntime.nativeServicesAuthority(),
		imageSequenceImportAuthority: PRODUCT_ID === 'framescaper' ? FRAMESCAPER_IMAGE_SEQUENCE_IMPORT_AUTHORITY : null,
		watchImportAuthority: PRODUCT_ID === 'framescaper' ? Object.freeze({ currentOwner: currentRendererSaveOwner, isOwnerCurrent: isRendererSaveOwnerCurrent, locator: linkedVideoLocators.watchImportAuthority() }) : null,
		onFenced: (error) => { console.error('Framescaper native services were fenced:', cleanError(error)); void exitApplication(1); },
		...createFramescaperNativeServicesElectronPorts(settings, (error) => console.error('Framescaper native service failed:', cleanError(error))),
	});
	updates = createDesktopUpdates({ app, policyAllowed: managedPolicy.allows('ApplicationUpdatesAllowed'), currentVersion: APPLICATION_VERSION, appName: APP_NAME, tagPrefix: UPDATE_TAG_PREFIX, storage: desktopStorage, settings, shell, dialog, windowFor: () => mainWindow, handle });
	freesound = await createDesktopFreesoundIntegration({ fetchImpl: managedFetch(managedPolicy, 'FreesoundAllowed'), appOrigin: APP_ORIGIN, apiOrigin: 'https://soundscaper.org', channels: IPC, filePath: resolve(desktopStorage.stateRoot, 'freesound-session.json'), handle, platform: process.platform, productId: PRODUCT_ID, safeStorage, shell }); audiocom = await createDesktopAudiocomIntegration({ fetchImpl: managedFetch(managedPolicy, 'AudiocomAllowed'), appOrigin: APP_ORIGIN, apiOrigin: 'https://soundscaper.org', channels: IPC, filePath: resolve(desktopStorage.stateRoot, 'audiocom-session.json'), handle, platform: process.platform, productId: PRODUCT_ID, safeStorage, shell });
	const desktopSession = session.fromPartition(desktopSessionPartition);
	installManagedRequestPolicy(managedPolicy, desktopSession);
	await desktopSession.protocol.handle(APP_SCHEME, createProtocolHandler({
		productId: PRODUCT_ID,
		rendererRoot: resources.renderer,
		runtimeRoot: resources.runtime,
		readCapabilities, freesoundProxy: freesound.proxy, audiocomProxy: audiocom.proxy,
	}));
	if (applicationShutdown.requested) return;
	await registerIpcHandlers(desktopSession);
	if (headless) app.dock?.hide();
	else installDesktopApplicationMenu({
		Menu,
		appName: APP_NAME,
		platform: process.platform,
		onPreferences: () => sendToRenderer(IPC.menuCommand, { command: 'preferences' }),
	});
	await createWindow();
	nightlyTestsWindow = await createDesktopNightlyTestsWindow({ argv: startupOptionArguments, BrowserWindow, icon: desktopWindowOptions({ rendererRoot: resources.renderer, productId: PRODUCT_ID }).icon });
	nightlyTestsWindow?.once('closed', () => { nightlyTestsWindow = null; });
	if (!headless) void updates.startup().catch((error) => console.error('Desktop update failed:', cleanError(error)));

	app.on('activate', () => {
		if (!headless && !BrowserWindow.getAllWindows().length) void createWindow();
	});
	app.on('window-all-closed', () => {
		if (process.platform !== 'darwin') app.quit();
	});
}

async function createWindow() {
	if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
	rendererReady = false;
	windowClose.resetForWindow();
	mainWindow = new BrowserWindow({
		...desktopWindowOptions({ rendererRoot: resourceRoots().renderer, productId: PRODUCT_ID }),
		title: APP_NAME,
		width: 1440,
		height: 900,
		minWidth: 400,
		minHeight: 600,
		show: false,
		// The dark surface the editor actually paints (site.css --color-surface under
		// data-theme="dark"), so the frame the window shows before first paint does
		// not seam against the page. The web manifest declares the same value.
		backgroundColor: '#14100d',
		webPreferences: {
			preload: resolve(__dirname, 'preload.mjs'),
			additionalArguments: [`--soundscaper-product=${PRODUCT_ID}`, ...(SOAK_DEBUG_ENABLED ? [SOAK_DEBUG_FLAG] : []), ...(headless ? [HEADLESS_MACRO_ARGUMENT] : [])],
			backgroundThrottling: !headless,
			partition: desktopSessionPartition,
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
			webSecurity: true,
			allowRunningInsecureContent: false,
			webviewTag: false,
			devTools: !app.isPackaged,
		},
	});
	hideNativeWindowButtons(mainWindow, process.platform);
	lockNavigation(mainWindow);
	registerFocusedWindowAccelerators({
		window: mainWindow,
		platform: process.platform,
		development: !app.isPackaged,
		dispatch: (command) => sendToRenderer(IPC.menuCommand, { command }),
		runAction: runCurrentWindowAction,
	});
	desktopSmokeProbe.attach(mainWindow);
	const webContents = mainWindow.webContents;
	if (headless) webContents.once('render-process-gone', () => { void exitApplication(1); });
	else attachDesktopMainWindowRecovery({
		cleanup: async () => { retireRendererCloseRequest(webContents); await rendererOwnershipCleanup.drain(webContents); },
		editorUrl: `${APP_ORIGIN}/`,
		exit: exitApplication,
		isIntentional: () => windowClose.isIntentionalShutdown || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== webContents,
		reportError: (error) => console.error('Desktop renderer recovery failed:', cleanError(error)),
		webContents,
		windowFor: () => mainWindow,
	});
	webContents.on('did-start-navigation', (details) => {
		if (details.isMainFrame && !details.isSameDocument) revokeRendererSaveOwner(webContents);
	});
	webContents.on('did-frame-navigate', (_event, url, _code, _status, isMainFrame, frameProcessId, frameRoutingId) => {
		if (isMainFrame && isEditorDocumentUrl(url)) {
			activateRendererSaveOwner(webContents, frameProcessId, frameRoutingId);
		}
	});
	if (!headless) mainWindow.once('ready-to-show', () => mainWindow?.show());
	mainWindow.on('maximize', publishWindowState);
	mainWindow.on('unmaximize', publishWindowState);
	mainWindow.on('enter-full-screen', publishWindowState);
	mainWindow.on('leave-full-screen', publishWindowState);
	mainWindow.on('close', (event) => {
		windowClose.intercept(event, rendererReady, (request) => sendToRenderer(IPC.closeRequested, request));
	});
	mainWindow.on('closed', () => {
		revokeRendererSaveOwner(webContents);
		mainWindow = null;
		rendererReady = false;
		windowClose.retireRenderer();
	});
	await mainWindow.loadURL(`${APP_ORIGIN}/`);
	return mainWindow;
}

function activateRendererSaveOwner(webContents, processId, frameId) {
	if (!mainWindow || mainWindow.webContents !== webContents) return;
	const { revokedOwner } = rendererSaveOwnership.activate({ webContents, processId, frameId });
	if (revokedOwner) rendererOwnershipCleanup.start(revokedOwner);
}

function revokeRendererSaveOwner(webContents) {
	retireRendererCloseRequest(webContents);
	rendererOwnershipCleanup.revoke(webContents);
}

function retireRendererCloseRequest(webContents) {
	if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents !== webContents) return;
	rendererReady = false;
	windowClose.retireRenderer();
}

function rendererSaveOwnerFor(event) {
	return rendererSaveOwnership.ownerFor({
		sender: event.sender,
		processId: event.processId,
		frameId: event.frameId,
	});
}

function isRendererSaveOwnerCurrent(owner) { if (!owner || !rendererReady || !mainWindow || mainWindow.isDestroyed()) return false; try { return rendererSaveOwnership.currentOwnerFor(mainWindow.webContents) === owner; } catch { return false; } }

function currentRendererSaveOwner() { if (!rendererReady || !mainWindow || mainWindow.isDestroyed()) return null; try { return rendererSaveOwnership.currentOwnerFor(mainWindow.webContents); } catch { return null; } }

async function registerIpcHandlers(desktopSession) {
	registerCpuProfiler({ handle, windowFor: () => mainWindow, metrics: () => app.getAppMetrics(), mainPid: process.pid });
	if (PRODUCT_ID === 'soundscaper') blender = registerBlenderIpc({ handle, ownerFor: rendererSaveOwnerFor, isOwnerCurrent: isRendererSaveOwnerCurrent, removeHandler: (channel) => ipcMain.removeHandler(channel), dialog, windowFor: () => mainWindow, addonPath: resolve(__dirname, 'blender/soundscaper_blender.py') });
	captureSecurity = registerDesktopCaptureSecurity({
		appOrigin: APP_ORIGIN, desktopCapturer, desktopRoot: __dirname, desktopSession,
		createWebVcrWindow: (options) => new BrowserWindow(options), sessionFromPartition: (partition) => { const guestSession = session.fromPartition(partition); installManagedRequestPolicy(managedPolicy, guestSession, 'WebVcrAllowed'); return guestSession; },
		handle, removeHandler: (channel) => ipcMain.removeHandler(channel),
		ownerFor: rendererSaveOwnerFor,
		currentOwnerFor: (webContents) => rendererSaveOwnership.currentOwnerFor(webContents),
		observeWebVcrDisplaySecurityWitness: (value) => desktopSmokeProbe.observeWebVcrDisplaySecurityWitness(value),
		platform: process.platform, productId: PRODUCT_ID, webVcrEnabled: FRAMESCAPER_WEB_VCR_ENABLED && managedPolicy.allows('WebVcrAllowed'),
		systemVersion: process.getSystemVersion?.() ?? '', webVcrSmokeTrust: framescaperWebVcrSmokeTrust(startupOptionArguments, { packaged: app.isPackaged, productId: PRODUCT_ID }), windowFor: () => mainWindow,
	});
	projectLibraryIpc = projectLibraryRuntime.registerRendererBridge({
		desktopRoot: __dirname,
		handle,
		ownerFor: rendererSaveOwnerFor,
		removeHandler: (channel) => ipcMain.removeHandler(channel),
		session: desktopSession,
	});
	soundscaperDelivery = await startSoundscaperDeliveryRegistration({ productId: PRODUCT_ID, applicationVersion: APPLICATION_VERSION, declaredApplicationVersion: DECLARED_APPLICATION_VERSION, releaseChannel: RELEASE_CHANNEL, nativePayloadLocation: Object.freeze({ applicationRoot: dirname(__dirname), packaged: app.isPackaged, resourcesPath: process.resourcesPath, platform: process.platform, arch: process.arch }), userDataPath: desktopStorage.stateRoot, instanceId: randomUUID(), processId: process.pid, projectLibraryRuntime, projectFiles: projectFileAssociations, handle, removeHandler: (channel) => ipcMain.removeHandler(channel), on: (channel, listener) => ipcMain.on(channel, listener), removeListener: (channel, listener) => ipcMain.removeListener(channel, listener), ownerFor: rendererSaveOwnerFor, dialog, windowFor: () => mainWindow });
	nativeServices?.registerRendererBridge({ handle, ownerFor: rendererSaveOwnerFor, removeHandler: (channel) => ipcMain.removeHandler(channel), on: (channel, listener) => ipcMain.on(channel, listener), removeListener: (channel, listener) => ipcMain.removeListener(channel, listener) });
	linkedVideoLocators.registerIpc({ dialog, handle, ownerFor: rendererSaveOwnerFor, windowFor: () => mainWindow });
	nativeTier = registerDesktopNativeTier({ channels: IPC, handle, ownerFor: rendererSaveOwnerFor, readCapabilities, settings, desktopRoot: __dirname, packaged: app.isPackaged, resourcesPath: process.resourcesPath, userDataPath: desktopStorage.configRoot, stateDataPath: desktopStorage.stateRoot, parentWindow: () => mainWindow, productId: PRODUCT_ID, nativePluginStateAuthority: () => projectLibraryRuntime.nativePluginStateAuthority() });
	await nativeTier.ready();
	registerDesktopNativeTierControls({ channels: IPC, handle, ownerFor: rendererSaveOwnerFor, settings, tier: nativeTier });
	externalFfmpegPreferences = await registerExternalFfmpegPreferences({ channels: IPC, handle, removeHandler: (channel) => ipcMain.removeHandler(channel), settings, dialog, windowFor: () => mainWindow, platform: process.platform, architecture: process.arch, userDataPath: desktopStorage.cacheRoot, environment: process.env });
	desktopCodecs = await registerDesktopCodecProviders({ channels: IPC, handle, removeHandler: (channel) => ipcMain.removeHandler(channel), ownerFor: rendererSaveOwnerFor, productId: PRODUCT_ID, externalFfmpegPreferences: externalFfmpegPreferences.service, platform: process.platform, architecture: process.arch, operatingSystemVersion: process.getSystemVersion(), userDataPath: desktopStorage.cacheRoot, desktopRoot: __dirname, runtimeRoot: resourceRoots().runtime, packaged: app.isPackaged, resourcesPath: process.resourcesPath, forkUtilityProcess: (modulePath, arguments_, options) => utilityProcess.fork(modulePath, arguments_, options), environment: process.env });
	handle(IPC.environment, () => ({
		platform: process.platform,
		arch: process.arch,
		version: APPLICATION_VERSION,
		development: !app.isPackaged,
		locale: settings.snapshot().locale, managedPreferences: { launchId: managedLaunchId, preferences: managedPolicy.editorPreferences },
		supportedLocales: [...SUPPORTED_LOCALES], runtimeVersions: { electron: process.versions.electron, chromium: process.versions.chrome, node: process.versions.node },
		capabilities: { displayAudio: process.platform === 'win32', updates: managedPolicy.allows('ApplicationUpdatesAllowed') && !desktopStorage.portable && process.windowsStore !== true && settings.snapshot().updatesEnabled },
	}));
	if (SOAK_DEBUG_ENABLED) { handle(IPC.soakDebugProcessMetrics, () => collectSoakDebugProcessMetrics(app)); handle(IPC.soakDebugCoverageCheckpoint, checkpointSoakMainCoverage); }
	registerProjectSavingIpc({ channels: IPC, handle, ownerFor: rendererSaveOwnerFor, files: projectFileAssociations, scapeReads: { resolve: (id, owner) => readCapabilities.resolveOriginalFileGrant(id, { owner }), register: (file, owner, edit) => registerRememberedScapeRead(readCapabilities, file, { owner, originalFiles: edit ? originalFiles : undefined }) }, storage: temporaryProjectStorage, chooseFolder: async (defaultPath) => { const result = await dialog.showOpenDialog(mainWindow, { title: 'Temporary data folder', defaultPath, properties: ['openDirectory', 'createDirectory'] }); return result.canceled ? null : result.filePaths[0] ?? null; }, prompt: (options) => dialog.showMessageBox(mainWindow, options) });
	registerFileCapabilityIpc({
		channels: IPC, desktopSmokeProbe, dialog, handle, opaqueId, ownerFor: rendererSaveOwnerFor, headlessFiles: headless?.files, wbPlusImportEnabled: desktopCodecs.wbPlusImportEnabled, sd2Files: desktopCodecs.sd2Files,
		pendingOpenProjects, readCapabilities, saves, saveTargets, originalFiles, sesxMediaSessions, legacyVideoImport: nativeServices?.importLegacyVideo ?? null, importCineForm: desktopCodecs.importCineForm && ((path, owner, register) => desktopCodecs.importCineForm(owner, path, register)), windowFor: () => mainWindow, projectDirectory: desktopStorage.projectsDirectory,
	});
	registerExternalMediaIpc({ channels: IPC, handle, ownerFor: rendererSaveOwnerFor, readCapabilities, acceptsFile }); handle(IPC.setLocale, async (_event, value) => {
		const locale = validateLocale(value);
		await settings.setLocale(locale);
		rendererReady = false;
		await mainWindow.loadURL(`${APP_ORIGIN}/`);
		return locale;
	});
	handle(IPC.checkForUpdates, () => updates.check(true));
	assistance = registerAssistance({ fetchImpl: managedFetch(managedPolicy, 'ModelDownloadsAllowed'), channels: IPC, handle, on, sendToRenderer, app, storagePaths: desktopStorage, settings, dialog, windowFor: () => mainWindow, externalFfmpegPreferences: externalFfmpegPreferences.service }); assistanceSemanticSearch = registerAssistanceSemanticSearchMainIpc({ handle, removeHandler: (channel) => ipcMain.removeHandler(channel), ownerFor: rendererSaveOwnerFor, query: assistance.semanticQuery });
	registerHostAffordances({ channels: IPC, handle, windowFor: () => mainWindow });
	handle(IPC.windowAction, (_event, action) => runCurrentWindowAction(action));
	handle(IPC.claimPendingProjectOpen, (event, id) => pendingOpenProjects.claimOffer(opaqueId(id, 64), rendererSaveOwnerFor(event)));
	on(IPC.rendererReady, () => {
		rendererReady = true;
		publishWindowState();
		void desktopSmokeProbe.rendererReady();
		void pendingOpenProjects.dispatch();
	});
	on(IPC.respondToClose, (_event, response) => respondToClose(response));
}

function respondToClose(value) {
	const reason = windowClose.respond(value);
	if (reason === 'quit') app.quit();
	else if (reason === 'window-close') mainWindow?.close();
}

function reportPendingProjectError(error) {
	void dialog.showMessageBox(mainWindow, {
		type: 'error',
		title: 'Could not open project',
		message: `${APP_NAME} could not read the selected project.`,
		detail: cleanError(error),
	});
}

function enqueueProjectPath(filePath) {
	if (headless || !filePath || !OPENABLE_PROJECT_EXTENSIONS.includes(extname(filePath).toLowerCase())) return;
	const absolutePath = isAbsolute(filePath) ? filePath : resolve(filePath);
	pendingOpenProjects.enqueue(absolutePath);
	if (rendererReady) void pendingOpenProjects.dispatch();
}

function lockNavigation(window) {
	window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	window.webContents.on('will-navigate', (event, url) => {
		if (!isEditorDocumentUrl(url)) event.preventDefault();
	});
	window.webContents.on('will-attach-webview', (event) => event.preventDefault());
}

function sendToRenderer(channel, value) {
	if (!mainWindow || mainWindow.isDestroyed()) return false;
	mainWindow.webContents.send(channel, value);
	return true;
}

function publishWindowState() {
	return onWindowStateChanged({
		windowFor: () => mainWindow,
		send: (state) => sendToRenderer(IPC.windowStateChanged, state),
	});
}

function runCurrentWindowAction(action) {
	return runWindowAction(action, {
		windowFor: () => mainWindow,
		quit: () => app.quit(),
		development: !app.isPackaged,
	});
}

function resourceRoots() {
	if (app.isPackaged) return { renderer: resolve(process.resourcesPath, 'renderer'), runtime: resolve(process.resourcesPath, 'runtime') };
	const stagedRoot = headless ? resolve(__dirname, '../..') : resolve(process.cwd(), '.desktop-build');
	const renderer = resolve(stagedRoot, 'renderer');
	if (!existsSync(renderer)) throw new Error(`Desktop renderer is not staged at ${renderer}`);
	return { renderer, runtime: resolve(stagedRoot, 'runtime') };
}

function opaqueId(value, length) {
	const id = String(value || '');
	if (id.length !== length || !/^[a-f0-9]+$/u.test(id)) throw new TypeError('Invalid opaque identifier');
	return id;
}

function cleanError(error) {
	return String(error?.message || 'Unknown error').replace(/[\r\n]/gu, ' ').slice(0, 300);
}

function projectLibrarySmokeEvidence(projectId) {
	if (!projectLibraryRuntime) throw new Error('Desktop project library is unavailable');
	return projectLibraryRuntime.smokeEvidence(projectId);
}

async function closeProjectLibraryHost() {
	const startup = projectLibraryStartup;
	if (startup) await startup.catch(() => undefined);
	const registration = projectLibraryIpc;
	await registration?.dispose();
	if (projectLibraryIpc === registration) projectLibraryIpc = null;
	const runtime = projectLibraryRuntime;
	await runtime?.close();
	if (projectLibraryRuntime === runtime) projectLibraryRuntime = null;
}
function finishExit(code) {
	if (!headless) { app.exit(code); return; }
	mainWindow?.destroy();
	// Chromium can write Local State during native shutdown. The macro services and window are already closed.
	void headless.cleanup().then(() => process.exit(code), (error) => {
		console.error('Could not remove the macro job profile:', cleanError(error));
		process.exit(code || 1);
	});
}

function exitApplication(code) {
	return applicationShutdown.requestExit(code);
}
