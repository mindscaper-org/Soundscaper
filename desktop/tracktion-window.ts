/* SPDX-License-Identifier: AGPL-3.0-only */

import { realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { shell } from 'electron';
import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, protocol, safeStorage, session, utilityProcess } from 'electron/main';

import { readClosedDomainArray, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS } from '../src/soundscaper/editor-native-plugin-state.ts';
import type { TracktionPlaybackArchiveProjection } from '../src/soundscaper/tracktion-edit-projection.ts';
import type { TracktionOpenedProject, TracktionProjectCommand } from '../src/soundscaper/tracktion-project-contract.ts';
import { tracktionMidiAuditionChannel } from '../src/soundscaper/tracktion-midi-audition-contract.ts';
import { registerBlenderIpc } from './blender-ipc.ts';
import { createTracktionArchiveUploads } from './tracktion-archive-uploads.ts';
import { IPC, READ_CAPABILITY_PREFIX } from './constants.js';
import { createTrustedDesktopIpc } from './main-trusted-ipc.ts';
import { DesktopMainWindowClose } from './main-window-recovery.ts';
import { enforceManagedIpc, installManagedRequestPolicy } from './managed-network-policy.ts';
import type { ManagedPolicy } from './managed-policy.ts';
import { registerDesktopMcpMain } from './mcp-main-registration.ts';
import { serveStaticFile } from './protocol.js';
import { configureSoundscaperCaptureSessionSecurityV1, type SoundscaperCaptureSessionSecuritySession } from './soundscaper-capture-session-security.ts';
import type { startSoundscaperDeliveryRegistration as StartDelivery } from './soundscaper-delivery-registration.mjs';
import { tracktionAiDenoiseHost } from './tracktion-ai-denoise-port.ts';
import { registerTracktionAraIpc, type TracktionAraRuntime } from './tracktion-ara-ipc.ts';
import type { TracktionAssistance } from './tracktion-assistance.ts';
import { tracktionAudioPreferences } from './tracktion-audio-preferences.ts';
import type { prepareTracktionDesktopShell } from './tracktion-desktop-shell.ts';
import { registerTracktionEffectAuthoringIpc, TRACKTION_EFFECT_AUTHORING } from './tracktion-effect-authoring-ipc.ts';
import { createTracktionLiveInputService, tracktionLiveInputChannels } from './tracktion-live-input.ts';
import type { TracktionLinkedMedia } from './tracktion-linked-media.ts';
import { registerTracktionMidiIpc } from './tracktion-midi-ipc.ts';
import { registerTracktionMidiAudition } from './tracktion-midi-audition.ts';
import { readTracktionEffectIdentity, type TracktionAiDenoiseHost, type TracktionOfflineEffectHost } from './tracktion-offline-effects.ts';
import type { TracktionLaunch } from './tracktion-peer.ts';
import { createTracktionPendingProjects, type TracktionPendingProjects } from './tracktion-pending-projects.ts';
import type { TracktionPluginLibrary } from './tracktion-plugin-library.ts';
import { registerTracktionProjectIpc, TRACKTION_PROJECT_LOST, TRACKTION_PROJECT_REQUEST, tracktionPlaybackArchiveChannels } from './tracktion-project-ipc.ts';
import type { TracktionProjectLibrary } from './tracktion-project-library.ts';
import { TracktionProjectService } from './tracktion-project-service.ts';
import { registerTracktionSharing } from './tracktion-sharing.ts';
import { registerTracktionSnapshotRenderIpc, tracktionRenderArchiveChannels, tracktionRenderFileChannels } from './tracktion-snapshot-render.ts';
import { prepareTracktionUtilitySession, startTracktionUtilitySession } from './tracktion-utility-session.ts';
import { registerTracktionVampIpc, TRACKTION_VAMP_REQUEST, type TracktionVampRuntime } from './tracktion-vamp-ipc.ts';
import { desktopWindowOptions, hideNativeWindowButtons } from './window-chrome.mjs';

// Chromium identifies IndexedDB and OPFS by both the session partition and origin.
const EDITOR_PROFILES = {
	production: { scheme: 'soundscaper-app', partition: 'persist:soundscaper-production', path: '/' },
	isolated: { scheme: 'soundscaper-tracktion-app', partition: 'persist:soundscaper-tracktion', path: '/index.html' },
} as const;
const SAVED_EFFECT_AVAILABILITY = 'soundscaper-tracktion:saved-effect-availability';
const CONVERT_EDITABLE_COPY = 'soundscaper-tracktion:convert-editable-copy';
type EditorProfile = keyof typeof EDITOR_PROFILES;

type ProjectPorts = ConstructorParameters<typeof TracktionProjectService>[0];
type TracktionProjectDialogs = Pick<ProjectPorts, 'chooseCreateDirectory' | 'chooseOpenProject' | 'chooseWave' | 'chooseExport'>;

export function registerTracktionScheme(profile: EditorProfile = 'isolated'): void {
	const { scheme } = EDITOR_PROFILES[profile];
	protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
}

export async function openTracktionWindow(options: {
	readonly bundleRoot: string;
	readonly scratchRoot: string;
	readonly peer: string;
	readonly projectLibrary: TracktionProjectLibrary;
	readonly projectLibraryPreload: string;
	readonly linkedMedia: TracktionLinkedMedia;
	readonly pendingProjects?: TracktionPendingProjects;
	readonly browserProfile?: EditorProfile;
	readonly utilityEntry?: string;
	readonly sharingStateRoot?: string;
	readonly delivery?: Readonly<{ desktopRoot: string; resourcesPath: string; stateRoot: string; releaseChannel: string }>;
	readonly mcp?: true;
	readonly blender?: { readonly addonPath: string; readonly preloadPath: string };
	readonly shell?: Awaited<ReturnType<typeof prepareTracktionDesktopShell>>;
	readonly show?: boolean;
	readonly dialogs?: TracktionProjectDialogs;
	readonly offlineEffects?: TracktionOfflineEffectHost;
	readonly pluginLibrary?: TracktionPluginLibrary;
	readonly vamp?: TracktionVampRuntime;
	readonly ara?: TracktionAraRuntime;
	readonly policy?: ManagedPolicy;
	readonly assistance?: TracktionAssistance;
}) {
	const [bundleRoot, executable, libraryPreloadPath] = await Promise.all([
		realpath(options.bundleRoot), realpath(options.peer), realpath(options.projectLibraryPreload),
	]);
	const { scheme, partition, path } = EDITOR_PROFILES[options.browserProfile ?? 'isolated'];
	const editorOrigin = `${scheme}://bundle`;
	const editorUrl = editorOrigin + path;
	const linkedMedia = options.linkedMedia;
	const pendingProjects = options.pendingProjects ?? createTracktionPendingProjects();
	const browserSession = session.fromPartition(partition);
	if (options.policy) installManagedRequestPolicy(options.policy, browserSession);
	browserSession.setPermissionCheckHandler(() => false);
	browserSession.setPermissionRequestHandler((_webContents, _permission, reply) => reply(false));
	let sharing: ReturnType<typeof registerTracktionSharing> | undefined;
	browserSession.protocol.handle(scheme, request => sharing?.serve(request) ?? serveEditorAsset(bundleRoot, request, scheme, editorUrl, linkedMedia));
	const libraryPreload = browserSession.registerPreloadScript({ type: 'frame', filePath: libraryPreloadPath });
	const mediaPreload = browserSession.registerPreloadScript({
		type: 'frame', filePath: resolve(import.meta.dirname, 'tracktion-linked-media-preload.cjs'),
	});
	const modelPreload = options.assistance && browserSession.registerPreloadScript({
		type: 'frame', filePath: resolve(import.meta.dirname, 'tracktion-assistance-preload.cjs'),
	});
	const araPreload = options.ara && browserSession.registerPreloadScript({
		type: 'frame', filePath: resolve(import.meta.dirname, 'tracktion-ara-preload.cjs'),
	});
	const sharingPreload = options.sharingStateRoot && browserSession.registerPreloadScript({
		type: 'frame', filePath: resolve(import.meta.dirname, 'tracktion-sharing-preload.cjs'),
	});
	const mcpPreload = options.mcp && browserSession.registerPreloadScript({
		type: 'frame', filePath: resolve(import.meta.dirname, 'tracktion-mcp-preload.cjs'),
	});
	const blenderPreload = options.blender && browserSession.registerPreloadScript({
		type: 'frame', filePath: options.blender.preloadPath,
	});
	const shellPreload = options.shell && browserSession.registerPreloadScript({
		type: 'frame', filePath: options.shell.preloadPath,
	});
	const deliveryPreload = options.delivery && browserSession.registerPreloadScript({
		type: 'frame', filePath: join(options.delivery.desktopRoot, 'tracktion-delivery-preload.cjs'),
	});

	const window = new BrowserWindow({
		title: 'Soundscaper', width: 1120, height: 720, show: options.show ?? true,
		...(options.shell && desktopWindowOptions({ rendererRoot: bundleRoot, productId: 'soundscaper' })),
		webPreferences: {
			partition, contextIsolation: true, sandbox: true, nodeIntegration: false,
			preload: resolve(import.meta.dirname, 'tracktion-preload.cjs'),
		},
	});
	if (options.shell) hideNativeWindowButtons(window, process.platform);
	window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	window.webContents.on('will-navigate', (event) => event.preventDefault());
	const windowClose = new DesktopMainWindowClose();
	let closeReady = false;
	const beginQuit = () => windowClose.beginQuit();
	app.on('before-quit', beginQuit);
	window.on('close', (event) => {
		windowClose.intercept(event, closeReady, (request) => window.webContents.send(IPC.closeRequested, request));
	});
	window.webContents.on('will-prevent-unload', (event) => {
		if (windowClose.isIntentionalShutdown || dialog.showMessageBoxSync(window, {
			type: 'question', message: 'Close the current project and discard unsaved changes?',
			buttons: ['Cancel', 'Discard changes'], defaultId: 0, cancelId: 0,
		}) === 1) event.preventDefault();
	});

	let denoise: TracktionAiDenoiseHost | undefined;
	const utilityEntry = options.utilityEntry ?? resolve(import.meta.dirname, 'tracktion-utility-process.ts');
	const effectHost = options.pluginLibrary ?? options.offlineEffects;
	const startPeer = (launch: Omit<TracktionLaunch, 'executable' | 'mode'> & ({ mode: 'open' } | { mode: 'create'; sampleRate: number })) => startTracktionUtilitySession(
		utilityProcess.fork, utilityEntry, { ...launch, executable }, effectHost, denoise,
	);
	const archives = createTracktionArchiveUploads<TracktionPlaybackArchiveProjection, TracktionOpenedProject>(options.scratchRoot, 'playback');
	const audioPreferences = tracktionAudioPreferences(join(app.getPath('userData'), 'Tracktion Audio Setup.json'));
	const capture = createTracktionLiveInputService({ scratchRoot: options.scratchRoot, preferences: audioPreferences, startPeer });
	const service = new TracktionProjectService({
		...(options.dialogs ?? projectDialogs(window)),
		scratchRoot: options.scratchRoot,
		audioPreferences,
		...(options.pluginLibrary ? { pluginLibrary: options.pluginLibrary } : {}),
		isOwnerCurrent: (owner) => owner === window && !window.isDestroyed(),
		onProjectLost: (owner, sessionId, message) => {
			if (owner === window && !window.isDestroyed() && window.webContents.getURL() === editorUrl) {
				window.webContents.send(TRACKTION_PROJECT_LOST, sessionId, message);
			}
		},
		startPeer,
		preparePlaybackPeer() {
			const prepared = prepareTracktionUtilitySession(utilityProcess.fork, utilityEntry, effectHost, denoise);
			return { startPeer: launch => prepared.start({ ...launch, executable }), close: prepared.close };
		},
	});
	const trust = {
		windowFor: () => window.isDestroyed() ? null : window,
		assertDocumentUrl: (url: string) => { if (url !== editorUrl) throw new Error('The Tracktion editor document is invalid.'); },
		beforeInvoke: (channel: string, args: readonly unknown[]) => {
			if (options.policy) enforceManagedIpc(options.policy, channel, args);
		},
	};
	const trusted = createTrustedDesktopIpc({ ipcMain, ...trust });
	const { handle } = trusted;
	const captureSecurity = options.shell && configureSoundscaperCaptureSessionSecurityV1({
		productId: 'soundscaper', platform: process.platform, trustedOrigin: editorOrigin,
		windowFor: trust.windowFor, isEditorDocumentUrl: url => url === editorUrl,
		session: browserSession as unknown as SoundscaperCaptureSessionSecuritySession,
		desktopCapturer: { getSources: options => desktopCapturer.getSources({ ...options, types: [...options.types] }) },
	});
	const host = options.shell?.register(window, editorUrl, handle, () => service.readEffectTimings(window));
	handle(IPC.windowCloseReady, () => { closeReady = true; });
	handle(IPC.respondToClose, (_event, value) => {
		const reason = windowClose.respond(value as Parameters<DesktopMainWindowClose['respond']>[0]);
		if (reason === 'quit') app.quit();
		else if (reason === 'window-close') window.close();
	});
	let documentOwner = {};
	let documentLifetime = new AbortController();
	const ownerFor = () => documentOwner;
	let delivery: Awaited<ReturnType<typeof StartDelivery>>;
	const assistanceIpcCleanup: (() => void)[] = [];
	const assistance = options.assistance?.(window, editorUrl, createTrustedDesktopIpc({
		...trust, ipcMain: {
			handle(channel, listener) {
				ipcMain.handle(channel, listener);
				assistanceIpcCleanup.push(() => ipcMain.removeHandler(channel));
			},
			on(channel, listener) {
				ipcMain.on(channel, listener);
				assistanceIpcCleanup.push(() => ipcMain.removeListener(channel, listener));
			},
		},
	}), ownerFor);
	if (assistance) denoise = tracktionAiDenoiseHost(assistance.denoising, window.webContents, () => documentLifetime.signal);
	const effectAuthoring = registerTracktionEffectAuthoringIpc({ handle, documentFor: ownerFor }, options.pluginLibrary?.authoring);
	const vamp = registerTracktionVampIpc({ handle, documentFor: ownerFor }, options.vamp);
	const renders = registerTracktionSnapshotRenderIpc({ scratchRoot: options.scratchRoot, startPeer }, { handle, documentFor: ownerFor });
	const midiAudition = registerTracktionMidiAudition({ scratchRoot: options.scratchRoot, startPeer }, { handle, documentFor: ownerFor });
	const removeHandler = (channel: string) => ipcMain.removeHandler(channel);
	const isActiveEditor = () => !window.isDestroyed() && window.webContents.getURL() === editorUrl;
	const blender = options.blender && registerBlenderIpc({ handle, removeHandler, ownerFor,
		isOwnerCurrent: owner => owner === documentOwner && isActiveEditor(),
		windowFor: () => window,
		dialog: { showOpenDialog: (_parent, settings) => dialog.showOpenDialog(window, settings) },
		addonPath: options.blender.addonPath,
	});
	const mcp = options.mcp && registerDesktopMcpMain({ handle, removeHandler,
		on: handle, off: removeHandler,
		currentOwner: ownerFor, ownerFor,
		isOwnerCurrent: owner => owner === documentOwner && isActiveEditor(),
		sendToRenderer: (channel, value) => {
			if (!isActiveEditor()) return false;
			window.webContents.send(channel, value);
			return true;
		},
	});
	if (options.sharingStateRoot) sharing = registerTracktionSharing({ origin: editorOrigin, stateRoot: options.sharingStateRoot,
		ownerSignal: () => documentLifetime.signal, ...(options.policy && { policy: options.policy }),
		handle, removeHandler, platform: process.platform, safeStorage, shell });
	const ara = registerTracktionAraIpc({ handle, documentFor: ownerFor, removeHandler }, options.ara);
	const midi = registerTracktionMidiIpc({ handle, documentFor: ownerFor, removeHandler,
		destination: { postMessage: (channel, message, ports) => {
			if (!isActiveEditor()) throw new Error('The MIDI instrument document is unavailable.');
			window.webContents.postMessage(channel, message, [...ports] as Electron.MessagePortMain[]);
		} },
	}, options.pluginLibrary?.midi);
	const libraryIpc = options.projectLibrary.registerRenderer({
		handle, removeHandler, ownerFor,
	});
	handle(CONVERT_EDITABLE_COPY, async (_event, intent) => {
		const signal = documentLifetime.signal;
		const entry = pathToFileURL(join(import.meta.dirname, 'tracktion-cross-product-document.mjs')).href;
		const { convertTracktionDesktopCopy } = await import(entry) as typeof import('./tracktion-cross-product-document.ts');
		signal.throwIfAborted();
		const result = await convertTracktionDesktopCopy(intent, options.projectLibrary.readCommittedProject);
		signal.throwIfAborted();
		return result;
	});
	linkedMedia.registerRenderer({ handle, removeHandler, ownerFor, windowFor: () => window, editorOrigin, pendingProjects,
		sendProjectOpen(descriptor) {
			if (window.isDestroyed() || window.webContents.getURL() !== editorUrl) return false;
			window.webContents.send(IPC.openProject, descriptor);
			return true;
		},
	});
	function retireDocumentOwner() {
		closeReady = false;
		void host?.retireProfiler();
		windowClose.retireRenderer();
		const retired = documentOwner;
		documentOwner = {};
		documentLifetime.abort();
		documentLifetime = new AbortController();
		pendingProjects.retire(retired);
		effectAuthoring.revoke(retired);
		void Promise.all([libraryIpc.revokeOwner(retired), linkedMedia.revokeOwner(retired),
			archives.revokeOwner(retired), renders.revokeOwner(retired), midiAudition.revokeOwner(retired), assistance?.revokeOwner(retired),
			revokePluginOwner(retired), midi.revokeOwner(retired), mcp?.revoke(), blender?.revokeOwner(retired), delivery?.revokeOwner(retired)]).catch(console.error);
	}
	const revokePluginOwner = (owner: object) => options.ara ? ara.revokeOwner(owner) : vamp.revokeOwner(owner);
	window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
		if (isMainFrame && !isSameDocument) retireDocumentOwner();
	});
	window.webContents.on('render-process-gone', retireDocumentOwner);
	registerTracktionProjectIpc({ handle, ownerFor: () => window, documentFor: ownerFor, service, archives });
	handle(SAVED_EFFECT_AVAILABILITY, async (_event, value) => {
		const effects = readClosedDomainArray(value, 'Saved Tracktion effects', 0, SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS.maximumEntries)
			.map(effect => readTracktionEffectIdentity(readClosedDomainRecord(effect, 'Saved Tracktion effect', ['format', 'stableId', 'sha256'])));
		const available: boolean[] = [];
		for (const effect of effects) available.push(await options.pluginLibrary?.canOpenStereo(effect) === true);
		return available;
	});
	handle(tracktionLiveInputChannels.open, (_event, value) => capture.open(value));
	handle(tracktionLiveInputChannels.read, (_event, value) => capture.read(value));
	handle(tracktionLiveInputChannels.close, (_event, value) => capture.close(value));
	let disposal: Promise<void> | undefined;
	function dispose(): Promise<void> {
		if (disposal) return disposal;
		app.removeListener('before-quit', beginQuit);
		ipcMain.removeHandler(IPC.windowCloseReady);
		ipcMain.removeHandler(IPC.respondToClose);
		pendingProjects.detach();
		ipcMain.removeHandler(TRACKTION_PROJECT_REQUEST);
		ipcMain.removeHandler(SAVED_EFFECT_AVAILABILITY);
		ipcMain.removeHandler(CONVERT_EDITABLE_COPY);
		ipcMain.removeHandler(TRACKTION_EFFECT_AUTHORING);
		ipcMain.removeHandler(TRACKTION_VAMP_REQUEST);
		ipcMain.removeHandler(tracktionMidiAuditionChannel);
		for (const channels of [tracktionPlaybackArchiveChannels, tracktionRenderArchiveChannels, tracktionRenderFileChannels]) {
			for (const channel of Object.values(channels)) ipcMain.removeHandler(channel);
		}
		for (const channel of Object.values(tracktionLiveInputChannels)) ipcMain.removeHandler(channel);
		browserSession.protocol.unhandle(scheme);
		browserSession.unregisterPreloadScript(libraryPreload);
		browserSession.unregisterPreloadScript(mediaPreload);
		if (modelPreload) browserSession.unregisterPreloadScript(modelPreload);
		if (araPreload) browserSession.unregisterPreloadScript(araPreload);
		if (sharingPreload) browserSession.unregisterPreloadScript(sharingPreload);
		if (mcpPreload) browserSession.unregisterPreloadScript(mcpPreload);
		if (blenderPreload) browserSession.unregisterPreloadScript(blenderPreload);
		if (shellPreload) browserSession.unregisterPreloadScript(shellPreload);
		if (deliveryPreload) browserSession.unregisterPreloadScript(deliveryPreload);
		host?.dispose();
		captureSecurity?.dispose();
		sharing?.dispose();
		ara.dispose();
		midi.dispose();
		documentLifetime.abort();
		for (const cleanup of assistanceIpcCleanup) cleanup();
		disposal = Promise.all([
			service.dispose(), archives.dispose(), renders.dispose(), midiAudition.dispose(), capture.dispose(), linkedMedia.dispose(),
			effectAuthoring.dispose(), revokePluginOwner(documentOwner), midi.revokeOwner(documentOwner),
			assistance?.dispose(), mcp?.dispose(), blender?.dispose(), delivery?.dispose(),
			libraryIpc.dispose().finally(() => options.projectLibrary.close()),
		]).then(() => undefined);
		return disposal;
	}
	window.once('closed', () => { void dispose().catch(console.error); });
	try {
		await assistance?.ready;
		if (options.delivery) {
			const setup = options.delivery;
			const entry = pathToFileURL(join(setup.desktopRoot, 'soundscaper-delivery-registration.mjs')).href;
			const { startSoundscaperDeliveryRegistration } = await import(entry) as { startSoundscaperDeliveryRegistration: typeof StartDelivery };
			const removals = new Map<object, () => void>();
			delivery = await startSoundscaperDeliveryRegistration({
				productId: 'soundscaper', releaseChannel: setup.releaseChannel,
				nativePayloadLocation: { applicationRoot: resolve(setup.desktopRoot, '..'), packaged: true, resourcesPath: setup.resourcesPath },
				userDataPath: setup.stateRoot, instanceId: randomUUID(), processId: process.pid,
				readProjectAuthority: (projectId: string) => options.projectLibrary.readDeliveryAuthority(projectId),
				projectFiles: linkedMedia.projectFiles,
				handle, removeHandler, ownerFor, dialog, windowFor: trust.windowFor,
				on(channel: string, listener: Parameters<typeof trusted.on>[1]) {
					removals.set(listener, trusted.on(channel, listener));
				},
				removeListener(_channel: string, listener: Parameters<typeof trusted.on>[1]) {
					removals.get(listener)?.(); removals.delete(listener);
				},
			});
		}
		await window.loadURL(editorUrl);
		void host?.startup().catch((error: unknown) => console.error('Desktop update failed:', error));
	} catch (error) {
		window.destroy();
		await dispose();
		throw error;
	}
	return { window, dispose, requestProject: (command: TracktionProjectCommand) => service.request(window, command) };
}

async function serveEditorAsset(root: string, request: Request, scheme: string, editorUrl: string, linkedMedia: TracktionLinkedMedia): Promise<Response> {
	const url = new URL(request.url);
	if ((request.method !== 'GET' && request.method !== 'HEAD') || url.protocol !== scheme + ':'
		|| url.hostname !== 'bundle' || url.port || url.username || url.password) return new Response(null, { status: 404 });
	if (url.pathname.startsWith(READ_CAPABILITY_PREFIX)) return await linkedMedia.serve(request, url);
	try {
		const editorDocument = url.href === editorUrl;
		return await serveStaticFile(request, root, editorDocument ? 'index.html' : url.pathname.slice(1), { productId: 'soundscaper', editorDocument });
	} catch {
		return new Response(null, { status: 404 });
	}
}

function projectDialogs(window: BrowserWindow): TracktionProjectDialogs {
	async function choose(options: Electron.OpenDialogOptions): Promise<string | null> {
		const result = await dialog.showOpenDialog(window, options);
		return result.canceled ? null : result.filePaths[0] ?? null;
	}
	return {
		chooseCreateDirectory: (legacyCopy) => choose({ title: legacyCopy ? 'Choose a folder for the Tracktion copy' : 'New project',
			properties: ['openDirectory', 'createDirectory'] }),
		chooseOpenProject: () => choose({
			title: 'Open project', properties: ['openFile'], filters: [{ name: 'Soundscaper projects', extensions: ['tracktionedit', 'sscape', 'scape'] }],
		}),
		chooseWave: () => choose({
			title: 'Import audio', properties: ['openFile'], filters: [{ name: 'WAV', extensions: ['wav'] }],
		}),
		chooseExport: async (format) => {
			const result = await dialog.showSaveDialog(window, {
				defaultPath: format === 'wav' ? 'Mix.wav' : 'Project.zip',
				filters: [{ name: format.toUpperCase(), extensions: [format] }],
			});
			return result.canceled ? null : result.filePath ?? null;
		},
	};
}
