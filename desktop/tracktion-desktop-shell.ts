/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { shell } from 'electron';
import { app, dialog, ipcMain, type BrowserWindow } from 'electron/main';

import { DECLARED_APPLICATION_VERSION, IPC, SUPPORTED_LOCALES, UPDATE_TAG_PREFIX } from './constants.js';
import { registerHostAffordances } from './host-affordances.mjs';
import type { createTrustedDesktopIpc } from './main-trusted-ipc.ts';
import type { ManagedPolicy } from './managed-policy.ts';
import type { DesktopSettingsStore } from './settings.js';
import { UPDATE_PREFERENCES_CHANNEL } from './update-preferences.ts';
import type { createDesktopUpdates as CreateDesktopUpdates } from './update-registration.mjs';
import { validateLocale } from './validation.js';
import { registerFocusedWindowAccelerators, runWindowAction } from './window-chrome.mjs';
import { CPU_PROFILE_CHANNEL, CPU_PROFILE_CANCEL_CHANNEL } from '../src/common/editor/cpu-profile-contract.ts';
import { createTracktionCpuProfiler, tracktionEditorCpuSeconds, type TracktionEffectTiming } from './tracktion-cpu-profile.ts';

type Handle = ReturnType<typeof createTrustedDesktopIpc>['handle'];
type ShellOptions = Readonly<{
	desktopRoot: string;
	preloadPath: string;
	settings: DesktopSettingsStore;
	policy: ManagedPolicy;
	stateRoot: string;
	portable: boolean;
	prepared: boolean;
	checkUpdatesOnStartup: boolean;
}>;

export async function prepareTracktionDesktopShell(options: ShellOptions) {
	const { settings, policy, preloadPath } = options;
	const version = DECLARED_APPLICATION_VERSION ?? app.getVersion();
	const updateEntry = pathToFileURL(join(options.desktopRoot, 'update-registration.mjs')).href;
	const createUpdates = options.prepared
		? (await import(updateEntry) as { createDesktopUpdates: typeof CreateDesktopUpdates }).createDesktopUpdates
		: undefined;
	const managedLaunchId = randomUUID();
	const development = !app.isPackaged;
	return {
		preloadPath,
		register(window: BrowserWindow, editorUrl: string, trusted: Handle,
			readEffects: () => Promise<readonly TracktionEffectTiming[]>) {
			const channels = new Set<string>();
			const handle: Handle = (channel, listener) => { trusted(channel, listener); channels.add(channel); };
			const windowFor = () => window.isDestroyed() ? null : window;
			const profiler = createTracktionCpuProfiler({ now: () => performance.now(), readEffects,
				editorCpuSeconds: () => tracktionEditorCpuSeconds(app.getAppMetrics(), process.pid, window.webContents.getOSProcessId()) });
			handle(CPU_PROFILE_CHANNEL, profiler.capture);
			handle(CPU_PROFILE_CANCEL_CHANNEL, profiler.cancel);
			const updateAllowed = policy.allows('ApplicationUpdatesAllowed');
			const updates = createUpdates?.({ app, appName: 'Soundscaper', tagPrefix: UPDATE_TAG_PREFIX,
				currentVersion: version, settings, storage: { stateRoot: options.stateRoot, portable: options.portable },
				policyAllowed: updateAllowed, shell, dialog, windowFor, handle });
			const runAction = (action: unknown) => runWindowAction(action, { windowFor, development, quit: () => app.quit() });
			handle(IPC.environment, () => ({
				platform: process.platform, arch: process.arch, version, development, locale: settings.snapshot().locale,
				managedPreferences: { launchId: managedLaunchId, preferences: policy.editorPreferences },
				supportedLocales: [...SUPPORTED_LOCALES], capabilities: { displayAudio: process.platform === 'win32' },
				runtimeVersions: { electron: process.versions.electron, chromium: process.versions.chrome, node: process.versions.node },
			}));
			handle(IPC.windowAction, (_event, action) => runAction(action));
			handle(IPC.setLocale, async (_event, value) => {
				const locale = await settings.setLocale(validateLocale(value));
				await window.loadURL(editorUrl);
				return locale;
			});
			handle(IPC.checkForUpdates, () => updates?.check(true) ?? { status: 'disabled' });
			if (!updates) handle(UPDATE_PREFERENCES_CHANNEL, () => ({ available: false, enabled: false }));
			registerHostAffordances({ channels: IPC, handle, windowFor });
			const publish = () => {
				if (window.isDestroyed() || window.webContents.getURL() !== editorUrl) return;
				window.webContents.send(IPC.windowStateChanged, { maximized: window.isMaximized(), fullscreen: window.isFullScreen() });
			};
			window.on('maximize', publish).on('unmaximize', publish)
				.on('enter-full-screen', publish).on('leave-full-screen', publish);
			const disposeAccelerators = registerFocusedWindowAccelerators({ window, platform: process.platform,
				development, dispatch: () => undefined, runAction });
			return {
				async startup() { if (options.checkUpdatesOnStartup) await updates?.startup(); },
				retireProfiler: profiler.cancel,
				dispose() {
					disposeAccelerators();
					if (!window.isDestroyed()) {
						window.removeListener('maximize', publish).removeListener('unmaximize', publish)
							.removeListener('enter-full-screen', publish).removeListener('leave-full-screen', publish);
					}
					for (const channel of channels) ipcMain.removeHandler(channel);
				},
			};
		},
	};
}
