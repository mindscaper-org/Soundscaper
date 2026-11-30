/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PreferencePanel } from '@soundscaper/design-system/PreferencePanel';
import PreferenceCheckbox from '../EditorPreferenceCheckbox.tsx';
import { ProcessingButton as Button } from './ProcessingButton.tsx';
import {
	resolveSoundscaperNativeServicesBridge,
	soundscaperNativeServicesStoreFor,
	type NativePluginAvailability,
	type SoundscaperNativeServicesBridge,
} from '../soundscaper-native-services-bridge.ts';
import { resolveSoundscaperNativeServicesCopy } from '../soundscaper-native-services-copy.ts';
import { createSoundscaperNativeServicesDialogRuntime } from '../soundscaper-native-services-dialog-runtime.ts';
import {
	EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE,
	setSoundscaperPluginFolderConsent,
	soundscaperNativeServicesActionKey,
	type SoundscaperNativeServicesDialogAction,
} from '../soundscaper-native-services-dialog-model.ts';
import type { SoundscaperNativeEffectPanelProps } from './SoundscaperNativeEffectPanels.tsx';
import { soundscaperPluginScanRuntimeFor } from '../soundscaper-plugin-scan-runtime.ts';
import SoundscaperPluginScanStatus from './SoundscaperPluginScanStatus.tsx';
import SoundscaperWinePreferences from './SoundscaperWinePreferences.tsx';
import { createNativePluginScanController, type NativePluginScanController } from '../../controller/effects/native-plugin-scan-controller.ts';
import { feedbackFailure, usePresentationFeedback } from '../presentation-feedback.ts';

type FolderCopy = Readonly<Record<string, string | undefined>>;
type TracktionPluginFoldersBridge = Pick<SoundscaperNativeServicesBridge,
	'nativePluginAvailability' | 'nativePluginScanProgress' | 'setNativePluginConsent' | 'scanNativePlugins'> & {
	setDiscoveryEnabled(enabled: boolean): Promise<boolean>;
};
const tracktionScanners = new WeakMap<TracktionPluginFoldersBridge, NativePluginScanController>();

export default function SoundscaperPluginFoldersPreferences({ productId, copy }: {
	readonly productId: string;
	readonly copy: FolderCopy;
}) {
	if (productId !== 'soundscaper') return null;
	const { soundscaperTracktionPluginFolders } = globalThis as typeof globalThis & {
		soundscaperTracktionPluginFolders?: TracktionPluginFoldersBridge;
	};
	if (typeof soundscaperTracktionPluginFolders?.setDiscoveryEnabled === 'function') {
		return <TracktionPluginFoldersPreferences bridge={soundscaperTracktionPluginFolders} copy={copy} />;
	}
	const bridge = resolveSoundscaperNativeServicesBridge();
	return bridge === null ? null : <PluginFoldersPreferences bridge={bridge} copy={copy} />;
}

function tracktionScannerFor(bridge: TracktionPluginFoldersBridge) {
	const existing = tracktionScanners.get(bridge);
	if (existing) return existing;
	const scanner = createNativePluginScanController(bridge);
	tracktionScanners.set(bridge, scanner);
	return scanner;
}

function TracktionPluginFoldersPreferences({ bridge, copy: hostCopy }: Readonly<{ bridge: TracktionPluginFoldersBridge; copy: FolderCopy }>) {
	const copy = resolveSoundscaperNativeServicesCopy(hostCopy);
	const scanner = tracktionScannerFor(bridge);
	const scan = useSyncExternalStore(scanner.subscribe, scanner.getSnapshot, scanner.getSnapshot);
	const [plugins, setPlugins] = useState<NativePluginAvailability | null>(null);
	const [working, setWorking] = useState(false);
	const [error, setError] = usePresentationFeedback(hostCopy);
	const pending = useRef(false);
	useEffect(() => {
		if (scan.status === 'running') return undefined;
		let current = true;
		void bridge.nativePluginAvailability().then(value => { if (current) setPlugins(value); })
			.catch((cause: unknown) => { if (current) setError(feedbackFailure(cause)); });
		return () => { current = false; };
	}, [bridge, scan.generation, scan.status, setError]);
	const run = (operation: () => Promise<NativePluginAvailability>): void => {
		if (pending.current) return;
		pending.current = true;
		setWorking(true);
		setError('');
		void operation().then(setPlugins).catch((cause: unknown) => setError(feedbackFailure(cause)))
			.finally(() => { pending.current = false; setWorking(false); });
	};
	return <PreferencePanel title={copy.pluginFolders}>
		{error && <p role="alert">{error}</p>}
		{plugins && <PreferenceCheckbox label={copy.pluginScanningEnabled} checked={plugins.enabled} disabled={working}
			onChange={enabled => run(async () => {
				const applied = await bridge.setDiscoveryEnabled(enabled);
				scanner.setEnabled(applied);
				return { ...plugins, enabled: applied };
			})} />}
		<SoundscaperPluginScanStatus scan={scan} plugins={plugins} copy={copy} />
		<SoundscaperPluginFoldersPanel copy={copy} state={{ ...EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, plugins }}
			disabled={working || scan.status === 'running'} scanning={scan.status === 'running'}
			perform={action => { if (action.type === 'consent') run(() => setSoundscaperPluginFolderConsent(bridge, action, plugins)); }}
			scanFolders={() => { void scanner.scan(); }} />
	</PreferencePanel>;
}

function PluginFoldersPreferences({ bridge, copy: hostCopy }: {
	readonly bridge: SoundscaperNativeServicesBridge;
	readonly copy: FolderCopy;
}) {
	const copy = useMemo(() => resolveSoundscaperNativeServicesCopy(hostCopy), [hostCopy]);
	const runtime = useMemo(() => createSoundscaperNativeServicesDialogRuntime(bridge), [bridge]);
	const store = soundscaperNativeServicesStoreFor(bridge);
	const tier = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
	const state = useSyncExternalStore(runtime.subscribe, runtime.getState, runtime.getState);
	const scanner = soundscaperPluginScanRuntimeFor(bridge);
	const scan = useSyncExternalStore(scanner.subscribe, scanner.getSnapshot, scanner.getSnapshot);
	useEffect(() => { void runtime.perform({ type: 'refresh' }); }, [runtime, tier?.pluginEnabled, scan.generation, scan.status]);
	const perform = (action: SoundscaperNativeServicesDialogAction): void => { void runtime.perform(action); };
	return <PreferencePanel title={copy.pluginFolders}>
		{state.error && <p role="alert">{state.error}</p>}
		<p>{copy.pluginFoldersHelp}</p>
		<SoundscaperPluginScanStatus scan={scan} plugins={state.plugins} copy={copy} />
		<SoundscaperPluginFoldersPanel copy={copy} state={state}
			disabled={state.pending !== null || scan.status === 'running'} perform={perform}
			scanning={scan.status === 'running'} scanFolders={() => { void scanner.scan().then(() => runtime.perform({ type: 'refresh' })); }} />
	</PreferencePanel>;
}

export function SoundscaperPluginFoldersPanel({ copy, state, disabled, perform, scanning: backgroundScanning = false, scanFolders }: SoundscaperNativeEffectPanelProps & {
	readonly scanning?: boolean;
	readonly scanFolders?: () => void;
}) {
	const plugins = state.plugins;
	const removalFocus = useRef<{ button: HTMLButtonElement; group: HTMLFieldSetElement } | null>(null);
	useEffect(() => {
		if (disabled || !removalFocus.current) return;
		const { button, group } = removalFocus.current;
		removalFocus.current = null;
		if (!group.isConnected || button.ownerDocument.activeElement !== button.ownerDocument.body) return;
		const next = button.isConnected ? button : group.querySelector<HTMLButtonElement>('[data-native-plugin-add]');
		if (next && !next.disabled) next.focus();
	}, [disabled, plugins]);
	const formats = (plugins?.consent.formats ?? []).filter((format) => format.supported);
	const canScan = plugins?.enabled === true && !plugins.quarantined && plugins.payload.status === 'available';
	const folders = formats.flatMap((format) => format.roots.filter((root) => root.admitted)
		.map((root) => ({ format: format.format, rootId: root.rootId })));
	const scanning = backgroundScanning || Object.values(state.scans).some((scan) => scan.running);
	return <div className="kw-plugin-folder-preferences">
		<SoundscaperWinePreferences wine={plugins?.consent.linuxWineVst3} copy={copy} disabled={disabled} perform={perform} />
		{plugins?.consent.windowsX86Vst2?.supported && <PreferenceCheckbox
			label={copy.windowsX86Vst2} checked={plugins.consent.windowsX86Vst2.enabled} disabled={disabled}
			onChange={(checked) => perform({ type: 'consent', format: 'vst2',
				consent: checked ? 'enable-x86-vst2' : 'disable-x86-vst2' })} />}
		{formats.map((format) => {
			const custom = format.roots.filter((root) => root.origin === 'custom' && root.admitted);
			return <fieldset key={format.format} data-native-plugin-format={format.format}>
				<legend>{format.format === 'au' ? copy.pluginFormatAudioUnits : format.format === 'vamp' ? copy.pluginFormatVamp : format.format.toUpperCase()}</legend>
				<div className="kw-plugin-folder-preferences__system">
					{format.roots.filter((root) => root.origin === 'standard').map((root) => <PreferenceCheckbox
						key={root.rootId} label={root.name} checked={root.admitted} disabled={disabled}
						onChange={(checked) => perform({ type: 'consent', format: format.format,
							consent: checked ? 'add-standard-root' : 'remove-root', rootId: root.rootId })} />)}
				</div>
				<p className="kw-plugin-folder-preferences__label">{copy.customPluginPaths}</p>
				{custom.length > 0 ? <ul className="kw-plugin-folder-preferences__paths">
					{custom.map((root) => <li key={root.rootId}>
						<span>{root.displayPath ?? root.name}</span>
						<Button disabled={disabled} aria-label={`${copy.removePluginPath}: ${root.displayPath ?? root.name}`}
							onClick={(event) => {
								const button = event.currentTarget;
								const group = button.closest('fieldset');
								if (group && button.ownerDocument.activeElement === button) removalFocus.current = { button, group };
								perform({ type: 'consent', format: format.format, consent: 'remove-root', rootId: root.rootId });
							}}>
							{copy.removePluginPath}</Button>
					</li>)}
				</ul> : <p>{copy.noCustomPluginPaths}</p>}
				<Button disabled={disabled} data-native-plugin-add aria-label={`${copy.addPluginPath}: ${format.format.toUpperCase()}`}
					onClick={() => perform({ type: 'consent', format: format.format, consent: 'add-custom-root' })}>
					{copy.addPluginPath}</Button>
			</fieldset>;
		})}
		{formats.length > 0 && <Button disabled={disabled || scanning || !canScan || folders.length === 0}
			data-native-plugin-scan="true" onClick={() => {
				if (scanFolders) { scanFolders(); return; }
				for (const folder of folders) perform({ type: 'scan', ...folder });
			}}>{scanning ? copy.scanRunning : copy.scanPluginFolders}</Button>}
		{folders.map((folder) => {
			const scan = state.scans[soundscaperNativeServicesActionKey({ type: 'scan', ...folder })];
			return scan ? <p key={`${folder.format}:${folder.rootId}`} role="status" aria-live="polite">
				{`${folder.format.toUpperCase()}: ${scan.running ? copy.scanRunning
					: scan.status === 'failed' || scan.status === 'refused' ? scan.detail || scan.status
					: `${copy.scanEntries}: ${scan.entries.length}${scan.detail ? ` — ${scan.detail}` : ''}`}`}
			</p> : null;
		})}
	</div>;
}
