/* SPDX-License-Identifier: AGPL-3.0-only */

import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { takeCoverage } from 'node:v8';

import { app, dialog, Menu, type BrowserWindow } from 'electron/main';

import { IPC, RELEASE_CHANNEL } from './constants.js';
import { configureDesktopStorage } from './desktop-storage-bootstrap.ts';
import { exitAfterCoverageCheckpoint } from './coverage-checkpoint-exit.mjs';
import { createDesktopSaveSizeWarningConfirmation } from './save-size-warning-dialog.ts';
import { DesktopSettingsStore } from './settings.js';
import type { TracktionAraRuntime } from './tracktion-ara-ipc.ts';
import { probeTracktionDesktop, tracktionSmokeProfile } from './tracktion-desktop-smoke.ts';
import { prepareTracktionDesktopShell } from './tracktion-desktop-shell.ts';
import { prepareTracktionAssistance } from './tracktion-assistance.ts';
import type { openTracktionLinkedMedia as OpenTracktionLinkedMedia, TracktionLinkedMedia } from './tracktion-linked-media.ts';
import { createTracktionPendingProjects } from './tracktion-pending-projects.ts';
import type { openTracktionProjectLibrary as OpenTracktionProjectLibrary } from './tracktion-project-library.ts';
import { openTracktionWindow, registerTracktionScheme } from './tracktion-window.ts';
import type { TracktionPluginLibrary } from './tracktion-plugin-library.ts';
import type { TracktionVampRuntime } from './tracktion-vamp-ipc.ts';
import { loadWindowsManagedPolicy } from './windows-managed-policy.ts';
import { installDesktopApplicationMenu } from './window-chrome.mjs';

const root = resolve(import.meta.dirname, '..');
const development = !app.isPackaged;
const prepared = existsSync(join(root, 'desktop/tracktion-utility-process.mjs'));
const resources = development ? resolve(root, '..') : process.resourcesPath;
const smokeProfile = tracktionSmokeProfile(process.argv);
const userProfile = app.commandLine.getSwitchValue('user-data-dir');
const isolatedProfile = smokeProfile ?? (userProfile ? resolve(userProfile) : null);
const startupProfile = isolatedProfile ?? join(app.getPath('appData'), 'Soundscaper');
app.setName('Soundscaper');
app.setAppUserModelId('org.soundscaper.desktop');
mkdirSync(startupProfile, { mode: 0o700, recursive: true });
app.setPath('userData', startupProfile);
if (isolatedProfile) app.setPath('sessionData', isolatedProfile);
const storage = isolatedProfile ? null : configureDesktopStorage({
	app, appName: 'Soundscaper', platform: process.platform, environment: process.env, argv: process.argv,
});
const browserProfile = storage ? 'production' : 'isolated';
const profile = app.getPath('userData');
registerTracktionScheme(browserProfile);
const exit = (code: number) => exitAfterCoverageCheckpoint({ checkpoint: takeCoverage,
	exit: (exitCode: number) => app.exit(exitCode), reportError: (error: unknown) => console.error(error) }, code);
const pendingProjects = createTracktionPendingProjects();
let mainWindow: BrowserWindow | undefined;

app.on('open-file', (event, filePath) => {
	event.preventDefault();
	if (!smokeProfile) pendingProjects.openArguments(['--', filePath], process.cwd());
});

if (app.requestSingleInstanceLock()) {
	if (!smokeProfile) pendingProjects.openArguments(process.argv, process.cwd());
	app.on('second-instance', (_event, argv, workingDirectory) => {
		if (!smokeProfile) pendingProjects.openArguments(argv, workingDirectory);
		if (!mainWindow || mainWindow.isDestroyed()) return;
		if (mainWindow.isMinimized()) mainWindow.restore();
		mainWindow.show();
		mainWindow.focus();
	});
	void start().catch((error: unknown) => {
		console.error(error);
		exit(1);
	});
} else {
	app.quit();
}

async function start(): Promise<void> {
	storage?.prepareBeforeReady();
	if (storage) await storage.migrate();
	await app.whenReady();
	const peerName = process.platform === 'win32' ? 'soundscaper_tracktion_peer.exe' : 'soundscaper_tracktion_peer';
	const smokeProject = smokeProfile ? join(smokeProfile, 'Project') : null;
	let editor: Awaited<ReturnType<typeof openTracktionWindow>> | undefined;
	const plugins = await installedPlugins(() => editor?.window ?? null);
	const editorServicesRoot = prepared ? join(root, 'desktop') : join(root, '.desktop-build/tracktion-library');
	let library: Awaited<ReturnType<typeof OpenTracktionProjectLibrary>> | undefined;
	let linkedMedia: TracktionLinkedMedia | undefined;
	try {
		const policy = await loadWindowsManagedPolicy({ productId: 'soundscaper' });
		const settings = new DesktopSettingsStore(join(storage?.configRoot ?? profile, 'desktop-settings.json'));
		await settings.load([app.getLocale(), ...app.getPreferredSystemLanguages()], policy.desktopPreferences);
		const shell = await prepareTracktionDesktopShell({ desktopRoot: join(root, 'desktop'), settings, policy, prepared,
			preloadPath: join(editorServicesRoot, 'tracktion-shell-preload.cjs'), portable: storage?.portable ?? false,
			stateRoot: storage?.stateRoot ?? profile, checkUpdatesOnStartup: storage !== null });
		const assistance = prepared ? await prepareTracktionAssistance(root, resources, profile, policy, storage, settings) : undefined;
		installDesktopApplicationMenu({ Menu, appName: 'Soundscaper', platform: process.platform, onPreferences: () => {
			if (editor && !editor.window.isDestroyed()) editor.window.webContents.send(IPC.menuCommand, { command: 'preferences' });
		} });
		const libraryEntry = join(editorServicesRoot, 'tracktion-project-library.mjs');
		const { openTracktionProjectLibrary } = await import(pathToFileURL(libraryEntry).href) as { openTracktionProjectLibrary: typeof OpenTracktionProjectLibrary };
		library = await openTracktionProjectLibrary({
			configRoot: storage?.configRoot ?? profile, appDataPath: storage?.projectLibraryAppData ?? profile,
			confirmFileSizeWarning: createDesktopSaveSizeWarningConfirmation(warning => dialog.showMessageBox(warning)),
			onLeaseLost: (error) => {
				console.error('Soundscaper project library write access was lost.', error);
				editor?.window.destroy();
			},
		});
		const mediaEntry = join(editorServicesRoot, 'tracktion-linked-media.mjs');
		const { openTracktionLinkedMedia } = await import(pathToFileURL(mediaEntry).href) as { openTracktionLinkedMedia: typeof OpenTracktionLinkedMedia };
		linkedMedia = await openTracktionLinkedMedia(join(storage?.dataRoot ?? profile, 'linked-video-locators-project-v1.json'),
			storage?.configRoot ?? profile, storage?.projectsDirectory, library.temporaryStorage);
		editor = await openTracktionWindow({
			bundleRoot: prepared ? join(resources, 'renderer') : join(root, '.desktop-build/tracktion-editor'),
			peer: prepared ? join(resources, 'runtime/tracktion', peerName)
				: join(root, '.native-build/tracktion-session', process.platform === 'win32' ? 'Release' : '', peerName),
			...(prepared ? { utilityEntry: join(root, 'desktop/tracktion-utility-process.mjs') } : {}),
			scratchRoot: join(profile, 'Edit Sessions'),
			browserProfile,
			projectLibrary: library,
			projectLibraryPreload: join(editorServicesRoot, 'tracktion-project-library-preload.cjs'),
			linkedMedia,
			pendingProjects,
			policy,
			shell,
			blender: { addonPath: join(root, 'desktop/blender/soundscaper_blender.py'),
				preloadPath: join(editorServicesRoot, 'tracktion-blender-preload.cjs') },
			...(prepared ? { sharingStateRoot: storage?.stateRoot ?? profile, mcp: true } : {}),
			...(prepared && !smokeProject && { delivery: {
				desktopRoot: editorServicesRoot, resourcesPath: resources, stateRoot: storage?.stateRoot ?? profile,
				releaseChannel: RELEASE_CHANNEL,
			} }),
			...(assistance && { assistance }),
			...(plugins ? { pluginLibrary: plugins.library, vamp: plugins.vamp, ara: plugins.ara } : {}),
			...(smokeProject ? {
				show: false,
				dialogs: {
					chooseCreateDirectory: () => Promise.resolve(smokeProject),
					chooseOpenProject: () => Promise.resolve(null),
					chooseWave: () => Promise.resolve(null),
					chooseExport: () => Promise.resolve(null),
				},
			} : {}),
		});
	} catch (error) {
		await Promise.all([linkedMedia?.dispose(), library?.close(), plugins?.dispose()]);
		throw error;
	}
	const running = editor;
	if (smokeProject) {
		try { await probeTracktionDesktop(running, smokeProject); }
		finally {
			await running.dispose().finally(() => plugins?.dispose());
			running.window.destroy();
		}
		app.quit();
		return;
	}
	mainWindow = running.window;
	app.on('window-all-closed', () => app.quit());
	let shuttingDown = false;
	app.on('will-quit', (event) => {
		event.preventDefault();
		if (shuttingDown) return;
		shuttingDown = true;
		void running.dispose().finally(() => plugins?.dispose()).then(() => exit(0), (error: unknown) => {
			console.error(error);
			exit(1);
		});
	});
}

async function installedPlugins(parentWindow: () => Electron.BrowserWindow | null) {
	if (!prepared) return null;
	type PluginRuntime = { library: TracktionPluginLibrary; vamp: TracktionVampRuntime; ara: TracktionAraRuntime; dispose(): Promise<void> };
	const { startTracktionInstalledPlugins } = await import('./tracktion-installed-plugin-registration.mjs') as {
		startTracktionInstalledPlugins(options: { profile: string; parentWindow: typeof parentWindow; resourcesPath: string }): Promise<PluginRuntime>;
	};
	return await startTracktionInstalledPlugins({ profile, parentWindow, resourcesPath: resources });
}
