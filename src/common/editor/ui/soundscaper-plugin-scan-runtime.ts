/* SPDX-License-Identifier: AGPL-3.0-only */

import { createNativePluginScanController, type NativePluginScanController } from '../controller/effects/native-plugin-scan-controller.ts';
import { soundscaperNativeServicesStoreFor, type SoundscaperNativeServicesBridge } from './soundscaper-native-services-bridge.ts';

const SCANNERS = new WeakMap<SoundscaperNativeServicesBridge, NativePluginScanController>();
const tracktionScanners = new WeakMap<TracktionPluginFoldersBridge, NativePluginScanController>();

export type TracktionPluginFoldersBridge = Pick<SoundscaperNativeServicesBridge,
	'nativePluginAvailability' | 'nativePluginScanProgress' | 'setNativePluginConsent' | 'scanNativePlugins'> & {
	hasScanRoots(): Promise<boolean>;
	setDiscoveryEnabled(enabled: boolean): Promise<boolean>;
};

export function resolveTracktionPluginFoldersBridge(): TracktionPluginFoldersBridge | null {
	const { soundscaperTracktionPluginFolders } = globalThis as typeof globalThis & {
		soundscaperTracktionPluginFolders?: TracktionPluginFoldersBridge;
	};
	return typeof soundscaperTracktionPluginFolders?.hasScanRoots === 'function' ? soundscaperTracktionPluginFolders : null;
}

export function tracktionPluginScannerFor(bridge: TracktionPluginFoldersBridge): NativePluginScanController {
	const existing = tracktionScanners.get(bridge);
	if (existing) return existing;
	const scanner = createNativePluginScanController(bridge);
	tracktionScanners.set(bridge, scanner);
	return scanner;
}

type ScanInput = 'pointerdown' | 'keydown';
interface StartupScanWindow {
	setTimeout(callback: () => void, delay: number): number;
	clearTimeout(id: number): void;
	requestIdleCallback(callback: () => void, options: { timeout: number }): number;
	cancelIdleCallback(id: number): void;
	addEventListener(name: ScanInput, callback: () => void, capture: boolean): void;
	removeEventListener(name: ScanInput, callback: () => void, capture: boolean): void;
}

/** Start background folder scans after user input and foreground work have settled. */
export function scheduleTracktionStartupScan(scan: () => void, foregroundBusy: () => boolean, scope: StartupScanWindow = window): () => void {
	let timer: number | undefined;
	let idle: number | undefined;
	function cancelCallbacks(): void {
		if (timer !== undefined) scope.clearTimeout(timer);
		if (idle !== undefined) scope.cancelIdleCallback(idle);
		timer = idle = undefined;
	}
	function waitForQuiet(): void {
		cancelCallbacks();
		timer = scope.setTimeout(() => {
			timer = undefined;
			idle = scope.requestIdleCallback(() => {
				idle = undefined;
				if (foregroundBusy()) { waitForQuiet(); return; }
				stop();
				scan();
			}, { timeout: 2000 });
		}, 3000);
	}
	function stop(): void {
		cancelCallbacks();
		scope.removeEventListener('pointerdown', waitForQuiet, true);
		scope.removeEventListener('keydown', waitForQuiet, true);
	}
	scope.addEventListener('pointerdown', waitForQuiet, true);
	scope.addEventListener('keydown', waitForQuiet, true);
	waitForQuiet();
	return stop;
}

/** Preferences and the toast share one batch, even while the dialog is closed. */
export function soundscaperPluginScanRuntimeFor(bridge: SoundscaperNativeServicesBridge): NativePluginScanController {
	const existing = SCANNERS.get(bridge);
	if (existing) return existing;
	const scanner = createNativePluginScanController(bridge);
	SCANNERS.set(bridge, scanner);
	const tier = soundscaperNativeServicesStoreFor(bridge);
	tier.subscribe(() => {
		const snapshot = tier.getSnapshot();
		if (snapshot !== null) scanner.setEnabled(snapshot.pluginEnabled);
	});
	return scanner;
}
