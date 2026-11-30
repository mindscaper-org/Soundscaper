/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useRef, useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import { DialogFooter } from '@soundscaper/design-system/Footer';
import type { EnginePublicApi } from '../../engine/public-api.ts';
import { projectDurationFrames } from '../../project.js';
import { resolveVampAnalysisSelection } from '../../vamp-analysis-selection.ts';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import { feedbackFailure, usePresentationFeedback } from '../presentation-feedback.ts';
import { resolveSoundscaperNativeServicesCopy } from '../soundscaper-native-services-copy.ts';
import SoundscaperVampAnalyzerSurface from './SoundscaperVampAnalyzerSurface.tsx';
import type { SoundscaperVampAnalyzerController } from './soundscaper-vamp-analyzer-runtime.ts';

interface NativeVampDiscoveryState {
	readonly available: boolean;
	readonly granted: boolean;
	readonly roots: readonly Readonly<{ rootId: string; name: string; admitted: boolean; origin: string }>[];
	readonly entries: readonly Readonly<{ entryId: string; name: string; eligible: boolean;
		installations: readonly Readonly<{ installationId: string; allowed: boolean; selected: boolean; quarantined: boolean; version: string }>[];
	}>[];
}

interface NativeVampDiscoveryBridge {
	describe(): Promise<NativeVampDiscoveryState | null>;
	grant(): Promise<NativeVampDiscoveryState>;
	revoke(): Promise<NativeVampDiscoveryState>;
	addRoot(): Promise<NativeVampDiscoveryState>;
	addStandardRoot(rootId: string): Promise<NativeVampDiscoveryState>;
	removeRoot(rootId: string): Promise<NativeVampDiscoveryState>;
	scan(rootId: string): Promise<NativeVampDiscoveryState>;
	cancelScan(): Promise<unknown>;
	allow(installationId: string, enabled: boolean): Promise<NativeVampDiscoveryState>;
	select(installationId: string): Promise<NativeVampDiscoveryState>;
}

export default function TracktionVampAnalyzerDialog({ controller, snapshot, copy, editBlocked, onClose }: Readonly<{
	controller: SoundscaperVampAnalyzerController & { readonly engine: EnginePublicApi };
	snapshot: Readonly<{ selectedClipId?: string | null; selectedTrackId?: string | null }>;
	copy: Readonly<Record<string, string>>;
	editBlocked: boolean;
	onClose(): void;
}>) {
	const bridge = (globalThis as { soundscaperTracktionVamp?: NativeVampDiscoveryBridge }).soundscaperTracktionVamp;
	const text = resolveSoundscaperNativeServicesCopy(copy);
	const [status, setStatus] = useState<NativeVampDiscoveryState | null>(null);
	const [busy, setBusy] = useState(true);
	const [error, setError] = usePresentationFeedback(copy);
	const [analyzing, setAnalyzing] = useState(false);
	const active = useRef(false);
	const scanning = useRef(false);
	useEffect(() => {
		active.current = true;
		void bridge?.describe().then(value => { if (active.current) setStatus(value); })
			.catch((cause: unknown) => { if (active.current) setError(feedbackFailure(cause)); })
			.finally(() => { if (active.current) setBusy(false); });
		return () => {
			active.current = false;
			if (scanning.current) void bridge?.cancelScan().catch(console.error);
		};
	}, [bridge, setError]);
	if (!bridge) return null;
	const durationFrames = controller.project ? projectDurationFrames(controller.project) : 0;
	const selectedClipId = snapshot.selectedClipId ?? null;
	const selection = resolveVampAnalysisSelection(controller.project, selectedClipId, durationFrames);
	const hasAllowedAnalyzer = status?.entries.some(entry => entry.eligible && entry.installations.some(installation =>
		installation.allowed && !installation.quarantined && (installation.selected || entry.installations.length === 1)));
	const canAnalyze = status?.available && status.granted && hasAllowedAnalyzer && selection && !editBlocked;
	if (analyzing && selection) return <SoundscaperVampAnalyzerSurface copy={copy} onClose={onClose} input={{
		controller, bridge, engine: controller.engine, durationFrames, selectedClipId,
		selectedTrackId: snapshot.selectedTrackId ?? null, projectToken: controller.project,
	}} />;

	function run(operation: () => Promise<NativeVampDiscoveryState>): void {
		if (busy) return;
		setBusy(true);
		setError('');
		void operation().then(value => { if (active.current) setStatus(value); })
			.catch((cause: unknown) => { if (active.current) setError(feedbackFailure(cause)); })
			.finally(() => { if (active.current) setBusy(false); });
	}

	return <AudioEditorDialogShell title={text.vampAnalyzers} onClose={onClose} width={640}
		footer={<DialogFooter rightContent={<>
			<Button variant="secondary" onClick={onClose}>{copy.close}</Button>
			<Button variant="primary" disabled={busy || !canAnalyze} onClick={() => setAnalyzing(true)}>{copy.analyzeMenu}</Button>
		</>} />}>
		<div className="kw-audio-editor-dialog__form" aria-busy={busy}>
			{!status?.available ? <p role="status">{busy ? copy.loading : text.vampRuntimeUnavailable}</p> : <>
				<label><input type="checkbox" checked={status.granted} disabled={busy}
					onChange={event => run(event.currentTarget.checked ? bridge.grant : bridge.revoke)} /> {text.pluginScanningEnabled}</label>
				{status.granted && <>
					<fieldset><legend>{text.pluginFolders}</legend>
						{status.roots.map(folder => <div key={folder.rootId}>
							<span>{folder.name}</span>
							{folder.admitted ? <>
								<Button variant="secondary" disabled={busy} onClick={() => run(async () => {
									scanning.current = true;
									try { return await bridge.scan(folder.rootId); } finally { scanning.current = false; }
								})}>{text.scanPluginFolders}</Button>
								<Button variant="secondary" disabled={busy} onClick={() => run(() => bridge.removeRoot(folder.rootId))}>{text.removePluginPath}</Button>
							</> : <Button variant="secondary" disabled={busy} onClick={() => run(() => bridge.addStandardRoot(folder.rootId))}>{text.addPluginPath}</Button>}
						</div>)}
						<Button variant="secondary" disabled={busy} onClick={() => run(bridge.addRoot)}>{text.addPluginPath}</Button>
					</fieldset>
					<fieldset><legend>{text.installedPlugins}</legend>
						{status.entries.length === 0 && <p>{text.noInstalledPlugins}</p>}
						{status.entries.map(entry => <div key={entry.entryId}>
							<strong>{entry.name}</strong>
							{entry.installations.map(installation => <div key={installation.installationId}>
								<span>{installation.version}</span>
								<Button variant="secondary" disabled={busy || installation.quarantined}
									onClick={() => run(() => bridge.allow(installation.installationId, !installation.allowed))}>
									{installation.allowed ? text.revokePluginInstallation : text.allowPluginInstallation}</Button>
								{entry.installations.length > 1 && <Button variant="secondary" disabled={busy || !installation.allowed || installation.selected}
									onClick={() => run(() => bridge.select(installation.installationId))}>{text.selectPluginInstallation}</Button>}
							</div>)}
						</div>)}
					</fieldset>
					{!selection && <p>{copy.timeSelectionRequired}</p>}
				</>}
			</>}
			{error && <p role="alert" className="audio-editor-field-error">{error}</p>}
		</div>
	</AudioEditorDialogShell>;
}
