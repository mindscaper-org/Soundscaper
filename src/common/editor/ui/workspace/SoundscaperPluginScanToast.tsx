/* SPDX-License-Identifier: AGPL-3.0-only */

import { useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { iconNameToChar } from '../../audacity-iconcodes.js';
import type { NativePluginScanController } from '../../controller/effects/native-plugin-scan-controller.ts';
import EditorToast from '../EditorToast.tsx';
import { DesktopSpeedWarmupReadyContext } from '../DesktopSpeedWarmupGate.tsx';
import { resolveSoundscaperNativeServicesBridge } from '../soundscaper-native-services-bridge.ts';
import { resolveSoundscaperNativeServicesCopy } from '../soundscaper-native-services-copy.ts';
import { resolveTracktionPluginFoldersBridge, scheduleTracktionStartupScan, soundscaperPluginScanRuntimeFor, tracktionPluginScannerFor } from '../soundscaper-plugin-scan-runtime.ts';
import { openSoundscaperPluginManager } from './SoundscaperNativeServicesSurface.tsx';

interface Props {
	readonly copy: Readonly<Record<string, string | undefined>>;
	readonly controller: {
		getSnapshot?(): Readonly<{ importing?: unknown; exporting?: unknown; recording?: unknown; playbackOptions?: { preparing?: boolean } }>;
		getTelemetrySnapshot?(): Readonly<{ taskProgress?: unknown; transportState?: string }>;
	};
	readonly ready?: boolean;
	readonly openSurface: (surface: string, options: Readonly<{ section: string }>) => void;
	readonly openTracktionPluginManager?: () => void;
}

export default function SoundscaperPluginScanToast(props: Props) {
	const tracktion = (typeof __SCAPE_DESKTOP_RENDERER__ === 'undefined' || __SCAPE_DESKTOP_RENDERER__)
		? resolveTracktionPluginFoldersBridge() : null;
	if (tracktion) return <PluginScanToast {...props} scanner={tracktionPluginScannerFor(tracktion)}
		hasScanRoots={tracktion.hasScanRoots} openManager={props.openTracktionPluginManager} />;
	const bridge = resolveSoundscaperNativeServicesBridge();
	return bridge === null ? null : <PluginScanToast {...props} scanner={soundscaperPluginScanRuntimeFor(bridge)}
		openManager={() => openSoundscaperPluginManager(props.controller)} />;
}

function PluginScanToast({ scanner, controller, copy: hostCopy, ready, openSurface, hasScanRoots, openManager }: Props & {
	readonly scanner: NativePluginScanController;
	readonly hasScanRoots?: () => Promise<boolean>;
	readonly openManager?: () => void;
}) {
	const copy = resolveSoundscaperNativeServicesCopy(hostCopy);
	const scan = useSyncExternalStore(scanner.subscribe, scanner.getSnapshot, scanner.getSnapshot);
	const [dismissedGeneration, setDismissedGeneration] = useState<number | null>(null);
	const warmupReady = useContext(DesktopSpeedWarmupReadyContext);
	useEffect(() => {
		if (!hasScanRoots) { void scanner.startOnOpen(); return undefined; }
		if (!ready || !warmupReady) return undefined;
		let active = true;
		const stop = scheduleTracktionStartupScan(() => {
			void hasScanRoots().then(found => {
				if (active && found) return scanner.startOnOpen();
			}).catch(console.error);
		}, () => {
			const snapshot = controller.getSnapshot?.();
			const telemetry = controller.getTelemetrySnapshot?.();
			return Boolean(telemetry?.taskProgress || telemetry?.transportState === 'playing' || snapshot?.importing
				|| snapshot?.exporting || snapshot?.recording || snapshot?.playbackOptions?.preparing);
		});
		return () => { active = false; stop(); };
	}, [scanner, controller, ready, warmupReady, hasScanRoots]);
	if (scan.status === 'idle' || dismissedGeneration === scan.generation) return null;
	const running = scan.status === 'running';
	const title = running ? copy.pluginScanToastRunning
		: scan.status === 'cancelled' ? copy.pluginScanToastCancelled
			: scan.status === 'failed' ? copy.pluginScanToastFailed : copy.pluginScanToastComplete;
	const progress = copy.pluginScanToastProgress.replace('{completed}', String(scan.completed)).replace('{total}', String(scan.total));
	return <EditorToast id={`native-plugin-scan-${scan.generation}`} key={scan.generation} title={title}
		icon={iconNameToChar('PLUGIN')}
		type={scan.status === 'failed' ? 'warning' : running || scan.status === 'cancelled' ? 'info' : 'success'}
		description={running ? `${scan.currentFolder} · ${progress}` : scan.detail || `${copy.scanEntries}: ${scan.found}`}
		progress={running ? Math.round(scan.progress * 100) : undefined} persistent={running}
		actions={[running ? { label: copy.pluginScanToastPreferences, href: '#preferences/effects',
			onClick: () => openSurface('preferences', { section: 'effects' }) }
			: { label: copy.pluginScanToastManager, href: '#native-effect-manage',
				onClick: () => openManager?.() }]}
		dismissLabel={hostCopy.close} onDismiss={() => setDismissedGeneration(scan.generation)} />;
}
