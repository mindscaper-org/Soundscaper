/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '@soundscaper/design-system/Button';
import { DialogFooter } from '@soundscaper/design-system/Footer';
import { selectAudioEditorEditBlock } from '../../common/editor/edit-blocking.ts';
import { pluginEffectType } from '../../common/editor/effect-plugin-identity.ts';
import { readMidiTrack } from '../../common/editor/midi-model.ts';
import { midiNativeInstallationId } from '../../common/editor/midi-native-installation-id.ts';
import type { MidiNativeInstrument } from '../../common/editor/midi-native-instrument.ts';
import type { NativePluginRegistryView } from '../../common/editor/native-plugin-host-contract.ts';
import type { TracktionMidiInstrumentActions, TracktionMidiInstrumentBridge } from '../../common/editor/tracktion-midi-instrument-contract.ts';
import AudioEditorDialogShell from '../../common/editor/ui/AudioEditorDialogShell.tsx';
import { EditorComponentCopyProvider } from '../../common/editor/ui/EditorComponentCopyProvider.tsx';
import EditorControlLabel from '../../common/editor/ui/EditorControlLabel.tsx';
import PluginEffectPresetHeader from '../../common/editor/ui/inspector/PluginEffectPresetHeader.tsx';
import { notifyNativePluginRegistryChanged } from '../../common/editor/ui/native-plugin-registry-events.ts';
import { feedbackFailure, usePresentationFeedback } from '../../common/editor/ui/presentation-feedback.ts';
import { editorProjectEditSessionKey } from '../../common/editor/ui/project-edit-session-key.ts';
import { resolveSoundscaperNativeServicesCopy } from '../../common/editor/ui/soundscaper-native-services-copy.ts';
import { captureNativeProcessingReturnFocus } from '../../common/editor/ui/workspace/native-processing-return-focus.ts';
import type { TracktionEffectParameter, TracktionEffectParameterChange } from '../tracktion-effect-contract.ts';
import type { TracktionMidiController } from '../tracktion-midi-instrument-controller.ts';
import TracktionEffectParameters from './TracktionEffectParameters.tsx';

type Copy = Readonly<Record<string, string>>;
type VendorWindow = Readonly<{ close(save: boolean): Promise<void> }>;
type Controls = Readonly<{
	instrument: MidiNativeInstrument;
	parameters(): Promise<readonly TracktionEffectParameter[]>;
	update(changes: readonly TracktionEffectParameterChange[]): Promise<void>;
	readPreset(): Readonly<Record<string, unknown>>;
	applyPreset(params: Readonly<Record<string, unknown>>): Promise<void>;
	openVendorWindow(): Promise<VendorWindow | null>;
}>;
type Binding = Readonly<{
	bridge: TracktionMidiInstrumentBridge;
	actions: TracktionMidiInstrumentActions;
	trackId: string;
	openControls(trackId: string): Controls;
}>;

export function openTracktionMidiInstrumentSettings(controller: TracktionMidiController, binding: Binding, copy: Copy): () => void {
	const parent = document.querySelector('[data-audio-editor]') ?? document.body;
	const restoreFocus = captureNativeProcessingReturnFocus(document);
	const container = parent.appendChild(document.createElement('div'));
	const root = createRoot(container);
	let closed = false;
	function close(): void {
		if (closed) return;
		closed = true;
		queueMicrotask(() => { root.unmount(); container.remove(); restoreFocus(); });
	}
	root.render(<EditorComponentCopyProvider copy={copy} locale={document.documentElement.lang}>
		<InstrumentDialog controller={controller} binding={binding} copy={copy} close={close} />
	</EditorComponentCopyProvider>);
	return close;
}

function InstrumentDialog({ controller, binding: { bridge, actions, trackId, openControls }, copy, close }: Readonly<{
	controller: TracktionMidiController;
	binding: Binding;
	copy: Copy;
	close(): void;
}>) {
	const text = resolveSoundscaperNativeServicesCopy(copy);
	const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
	const sessionKey = editorProjectEditSessionKey(controller, controller.project?.id);
	const [openedSession] = useState(sessionKey);
	const [registry, setRegistry] = useState<NativePluginRegistryView>({ entries: [] });
	const native = readMidiTrack(controller.project?.tracks.find(track => track.id === trackId))?.instrument;
	const instrument = native && typeof native !== 'string' ? native : null;
	const [selected, setSelected] = useState(() => instrument ? midiNativeInstallationId(instrument) : '');
	const [parameterState, setParameters] = useState<{ state: string; rows: readonly TracktionEffectParameter[] } | null>(null);
	const [busy, setBusy] = useState(true);
	const [vendorOpen, setVendorOpen] = useState(false);
	const [error, setError] = usePresentationFeedback(copy);
	const mounted = useRef(false);
	const pending = useRef(true);
	const vendor = useRef<VendorWindow | null>(null);
	useEffect(() => {
		mounted.current = true;
		void bridge.listNativePlugins().then(result => { if (mounted.current) setRegistry(result); })
			.catch((cause: unknown) => { if (mounted.current) setError(feedbackFailure(cause)); })
			.finally(() => { pending.current = false; if (mounted.current) setBusy(false); });
		return () => { mounted.current = false; };
	}, [bridge, setError]);
	useEffect(() => () => {
		const window = vendor.current;
		vendor.current = null;
		if (window) void window.close(false).catch(console.error);
	}, []);
	const current = sessionKey === openedSession && snapshot.selectedTrackId === trackId;
	useEffect(() => { if (!current) close(); }, [current, close]);

	async function run(operation: () => Promise<void>): Promise<void> {
		if (pending.current || !current) return;
		try { await perform(operation); }
		catch (cause) { if (mounted.current) setError(feedbackFailure(cause)); }
	}

	async function perform(operation: () => Promise<void>): Promise<void> {
		if (pending.current || !current) throw new Error(text.working);
		pending.current = true;
		setBusy(true);
		setError('');
		try { await operation(); }
		finally { pending.current = false; if (mounted.current) setBusy(false); }
	}
	async function refresh(result: Promise<NativePluginRegistryView>): Promise<void> {
		const updated = await result;
		if (mounted.current) setRegistry(updated);
		notifyNativePluginRegistryChanged();
	}
	async function openVendor(controls: Controls): Promise<void> {
		const window = await controls.openVendorWindow();
		if (!window) throw new Error(text.vendorUiUnavailable);
		if (!mounted.current) { await window.close(false); return; }
		vendor.current = window;
		setVendorOpen(true);
		setParameters(null);
	}
	async function finishVendor(save: boolean): Promise<void> {
		const window = vendor.current;
		vendor.current = null;
		try { await window?.close(save); }
		finally { if (mounted.current) setVendorOpen(false); }
	}
	const dismiss = () => {
		if (pending.current) return;
		if (vendor.current) void run(async () => { await finishVendor(true); close(); });
		else close();
	};
	const entry = registry.entries.find(value => value.installations.some(installation => installation.installationId === selected));
	const installation = entry?.installations.find(value => value.installationId === selected);
	const blocked = !current || selectAudioEditorEditBlock(snapshot).blocked;
	const disabled = busy || blocked || vendorOpen;
	const controls = current && instrument ? openControls(trackId) : null;
	const parameters = parameterState?.state === controls?.instrument.state ? parameterState?.rows : undefined;
	return <AudioEditorDialogShell title={text.instrumentManage.replace(/…$/u, '')} width={640} onClose={dismiss}
		closeOnEscape={!busy} closeOnOutside={!busy} footer={<DialogFooter className="audio-editor-dialog-footer"
			rightContent={<Button variant="secondary" onClick={dismiss} disabled={busy}>{text.close}</Button>} />}>
		<div className="kw-audio-editor-dialog__form" aria-busy={busy}>
			<label className="kw-audio-editor-dialog__field">
				<EditorControlLabel>{text.installedPlugins}</EditorControlLabel>
				<select value={entry ? selected : ''} onChange={event => setSelected(event.currentTarget.value)} disabled={disabled}>
					<option value="">{text.choosePlugin}</option>
					{registry.entries.flatMap(value => value.installations.map(item => <option key={item.installationId} value={item.installationId}>
					{[value.name, value.vendor, value.format.toUpperCase(), item.version,
						item.quarantined ? text.pluginIncompatible : item.allowed ? text.pluginReady : text.pluginDisabled].filter(Boolean).join(' · ')}
					</option>))}
				</select>
			</label>
			{!busy && !registry.entries.length && <p role="status">{text.noInstalledPlugins}</p>}
			{entry && installation && <div className="kw-processing-actions">
				<Button variant="secondary" disabled={disabled || installation.quarantined} onClick={() => { void run(() => refresh(bridge.allowInstallation(selected, !installation.allowed))); }}>
					{installation.allowed ? text.revokePluginInstallation : text.allowPluginInstallation}
				</Button>
				<Button variant="primary" disabled={disabled || !installation.allowed || installation.quarantined
					|| !entry.eligible && entry.ineligibleReason !== 'identity-collision'} onClick={() => { void run(async () => {
					await actions.assign(trackId, selected, () => mounted.current && current);
					await refresh(bridge.listNativePlugins());
				}); }}>{text.assignInstrument}</Button>
			</div>}
			{controls && <>
				<PluginEffectPresetHeader controller={controller} copy={copy} name={controls.instrument.name} disabled={disabled}
					effectType={pluginEffectType(controls.instrument.format, controls.instrument.stablePluginId)}
					resetKey={`${String(sessionKey)}:${trackId}:${midiNativeInstallationId(controls.instrument)}`}
					currentParams={controls.readPreset()} read={controls.readPreset}
					apply={value => perform(async () => { await controls.applyPreset(value); if (mounted.current) setParameters(null); })} />
				{parameters ? <TracktionEffectParameters parameters={parameters} disabled={disabled} title={text.pluginParametersTitle}
					empty={text.pluginParametersUnavailable} applyLabel={text.storeInstrumentState} onApply={changes => { void run(async () => {
						await controls.update(changes);
						if (mounted.current) setParameters(null);
					}); }} /> : <Button variant="secondary" disabled={disabled} onClick={() => { void run(async () => {
					const rows = await controls.parameters();
					if (mounted.current) setParameters({ state: controls.instrument.state, rows });
				}); }}>{text.pluginParametersTitle}</Button>}
				{!vendorOpen && <Button variant="secondary" disabled={disabled} onClick={() => { void run(() => openVendor(controls)); }}>
					{text.openVendorUi}
				</Button>}
			</>}
			{vendorOpen && <div className="kw-processing-actions">
				<Button variant="primary" disabled={busy || blocked} onClick={() => { void run(() => finishVendor(true)); }}>{text.closeVendorUi}</Button>
				<Button variant="secondary" disabled={busy} onClick={() => { void run(() => finishVendor(false)); }}>{copy.savingDiscard ?? 'Discard'}</Button>
			</div>}
			{error && <p role="alert">{error}</p>}
		</div>
	</AudioEditorDialogShell>;
}
