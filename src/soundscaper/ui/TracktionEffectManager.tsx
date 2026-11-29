/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '@soundscaper/design-system/Button';
import { DialogFooter } from '@soundscaper/design-system/Footer';
import { selectAudioEditorEditBlock } from '../../common/editor/edit-blocking.ts';
import AudioEditorDialogShell from '../../common/editor/ui/AudioEditorDialogShell.tsx';
import { EditorComponentCopyProvider } from '../../common/editor/ui/EditorComponentCopyProvider.tsx';
import EditorControlLabel from '../../common/editor/ui/EditorControlLabel.tsx';
import { feedbackFailure, usePresentationFeedback } from '../../common/editor/ui/presentation-feedback.ts';
import { editorProjectEditSessionKey } from '../../common/editor/ui/project-edit-session-key.ts';
import { resolveSoundscaperNativeServicesCopy } from '../../common/editor/ui/soundscaper-native-services-copy.ts';
import { captureNativeProcessingReturnFocus } from '../../common/editor/ui/workspace/native-processing-return-focus.ts';
import type { createTracktionEffectAuthoring, TracktionEffectAuthoringController } from '../tracktion-effect-authoring.ts';
import type { TracktionEffectInstallation } from '../tracktion-effect-contract.ts';
import TracktionEffectParameters from './TracktionEffectParameters.tsx';

type Controller = TracktionEffectAuthoringController & Readonly<{ subscribe(listener: () => void): () => void }>;
type Authoring = ReturnType<typeof createTracktionEffectAuthoring>;
type EffectTarget = NonNullable<ReturnType<Authoring['target']>>;
type EffectTargets = Readonly<Record<'track' | 'clip', EffectTarget | null>>;
type ParameterState = Awaited<ReturnType<EffectTarget['openParameters']>>;
type VendorEditor = Awaited<ReturnType<EffectTarget['openVendorWindow']>>;
type Presentation = Readonly<{ copy: Readonly<Record<string, string>>; locale: string }>;

export function openTracktionEffectManager(controller: Controller, authoring: Authoring, presentation: Presentation, requestedStableId?: string): () => void {
	const parent = document.querySelector('[data-audio-editor]') ?? document.body;
	const restoreFocus = captureNativeProcessingReturnFocus(document);
	const targets = { track: authoring.target(), clip: authoring.target('clip') };
	const container = parent.appendChild(document.createElement('div'));
	const root = createRoot(container);
	let closed = false;
	function close(): void {
		if (closed) return;
		closed = true;
		queueMicrotask(() => { root.unmount(); container.remove(); restoreFocus(); });
	}
	root.render(<EditorComponentCopyProvider {...presentation}>
		<TracktionEffectManagerDialog controller={controller} authoring={authoring} copy={presentation.copy}
			targets={targets} requestedStableId={requestedStableId} close={close} />
	</EditorComponentCopyProvider>);
	return close;
}

function TracktionEffectManagerDialog({ controller, authoring, targets, requestedStableId, copy, close }: Readonly<{
	controller: Controller;
	authoring: Authoring;
	targets: EffectTargets;
	requestedStableId?: string;
	copy: Presentation['copy'];
	close(): void;
}>) {
	const text = resolveSoundscaperNativeServicesCopy(copy);
	const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
	const projectId = (controller.project as { id?: string } | null)?.id;
	const sessionKey = editorProjectEditSessionKey(controller, projectId);
	const [openedSession] = useState(sessionKey);
	const [choices, setChoices] = useState<readonly TracktionEffectInstallation[]>([]);
	const [selected, setSelected] = useState('');
	const [scope, setScope] = useState<'track' | 'clip'>(targets.track ? 'track' : 'clip');
	const [effectId, setEffectId] = useState('');
	const [parameters, setParameters] = useState<ParameterState | null>(null);
	const [vendorOpen, setVendorOpen] = useState(false);
	const [busy, setBusy] = useState(true);
	const [error, setError] = usePresentationFeedback(copy);
	const pending = useRef(true);
	const mounted = useRef(false);
	const vendor = useRef<VendorEditor | null>(null);
	useEffect(() => {
		mounted.current = true;
		void authoring.catalog().then(value => {
			if (!mounted.current) return;
			setChoices(value);
			setSelected(value.find(choice => requestedStableId && choice.stableId === requestedStableId)?.id ?? '');
		})
			.catch((cause: unknown) => { if (mounted.current) setError(feedbackFailure(cause)); })
			.finally(() => { pending.current = false; if (mounted.current) setBusy(false); });
		return () => { mounted.current = false; };
	}, [authoring, requestedStableId, setError]);
	useEffect(() => () => {
		const editor = vendor.current;
		vendor.current = null;
		if (editor) void editor.close(false).catch(console.error);
	}, []);
	useEffect(() => { if (sessionKey !== openedSession) close(); }, [sessionKey, openedSession, close]);

	function run(operation: () => Promise<void>): void {
		if (pending.current || sessionKey !== openedSession) return;
		pending.current = true;
		setBusy(true);
		setError('');
		void operation().catch((cause: unknown) => { if (mounted.current) setError(feedbackFailure(cause)); })
			.finally(() => { pending.current = false; if (mounted.current) setBusy(false); });
	}

	const choice = choices.find(({ id }) => selected === id);
	const target = targets[scope];
	const blocked = selectAudioEditorEditBlock(snapshot).blocked || sessionKey !== openedSession;
	const attached = sessionKey === openedSession ? target?.effects() ?? [] : [];
	const attachedSelection = attached.find(effect => effect.id === effectId);
	async function editEffect(id: string): Promise<void> {
		setParameters(null);
		setEffectId(id);
		const editor = await target?.openParameters(id);
		if (editor && mounted.current) setParameters(editor);
	}
	async function openVendor(id: string): Promise<void> {
		const editor = await target?.openVendorWindow(id);
		if (!editor) return;
		if (!mounted.current) {
			await editor.close(false);
			return;
		}
		vendor.current = editor;
		setParameters(null);
		setVendorOpen(true);
	}
	async function finishVendor(save: boolean): Promise<void> {
		const editor = vendor.current;
		vendor.current = null;
		try { await editor?.close(save); }
		finally { if (mounted.current) setVendorOpen(false); }
	}
	const dismiss = () => {
		if (pending.current) return;
		if (vendor.current) run(async () => { await finishVendor(true); close(); });
		else close();
	};
	return <AudioEditorDialogShell title={text.pluginManage} width={540} onClose={dismiss} closeOnEscape={!busy} closeOnOutside={!busy}
		footer={<DialogFooter className="audio-editor-dialog-footer"
			rightContent={<Button variant="secondary" onClick={dismiss} disabled={busy}>{copy.close ?? 'Close'}</Button>} />}>
		<div className="kw-audio-editor-dialog__form" aria-busy={busy}>
			<label className="kw-audio-editor-dialog__field">
				<EditorControlLabel>{text.installedPlugins}</EditorControlLabel>
				<select value={choice?.id ?? ''} disabled={busy || vendorOpen || !choices.length} onChange={event => setSelected(event.currentTarget.value)}>
					<option value="">{text.choosePlugin}</option>
					{choices.map(({ id, name, vendor, format }) => <option key={id} value={id}>{[name, vendor, format.toUpperCase()].filter(Boolean).join(' · ')}</option>)}
				</select>
			</label>
			<Button variant="secondary" disabled={busy || vendorOpen} onClick={() => run(async () => {
				const value = await authoring.scan();
				if (!mounted.current) return;
				setChoices(value);
				setSelected(previous => previous || (requestedStableId ? value.find(choice => choice.stableId === requestedStableId)?.id ?? '' : ''));
			})}>{text.scanPluginFolders}</Button>
			{!busy && choices.length === 0 && <p>{text.noInstalledPlugins}</p>}
			{targets.track && targets.clip ? <label className="kw-audio-editor-dialog__field">
				<EditorControlLabel>{copy.effectTarget ?? 'Effect target'}</EditorControlLabel>
				<select value={scope} disabled={busy || vendorOpen} onChange={event => {
					setScope(event.currentTarget.value === 'clip' ? 'clip' : 'track');
					setEffectId('');
					setParameters(null);
				}}>
					<option value="track">{copy.track ?? 'Track'} · {targets.track.name}</option>
					<option value="clip">{copy.clip ?? 'Clip'} · {targets.clip.name}</option>
				</select>
			</label> : <p>{target?.name || text.selectAudioTrack}</p>}
			<Button variant="primary" disabled={busy || blocked || vendorOpen || !target || !choice} onClick={() => run(async () => {
				const added = target && choice && await target.add(choice.id);
				if (added && mounted.current) await editEffect(added);
			})}>{copy.addEffect ?? 'Add effect'}</Button>
			{attached.length > 0 && <>
				<label className="kw-audio-editor-dialog__field">
					<EditorControlLabel>{text.audioPluginEffects}</EditorControlLabel>
					<select value={attachedSelection?.id ?? ''} disabled={busy || vendorOpen} onChange={event => {
						setEffectId(event.currentTarget.value);
						setParameters(null);
					}}>
						<option value="">{text.choosePlugin}</option>
						{attached.map((effect, index) => <option key={effect.id} value={effect.id}>
							{index + 1}. {choices.find(choice => choice.stableId === effect.context.stablePluginId
								&& choice.format === effect.context.format)?.name ?? effect.context.stablePluginId}
						</option>)}
					</select>
				</label>
				{attachedSelection && <Button variant="secondary" disabled={busy || blocked || vendorOpen} onClick={() => run(() => editEffect(attachedSelection.id))}>
					{text.pluginParametersTitle}
				</Button>}
				{attachedSelection && target?.hasVendorWindows && !vendorOpen && <Button variant="secondary" disabled={busy || blocked}
					onClick={() => run(() => openVendor(attachedSelection.id))}>{text.openVendorUi}</Button>}
			</>}
			{vendorOpen && <>
				<Button variant="primary" disabled={busy || blocked} onClick={() => run(() => finishVendor(true))}>{text.closeVendorUi}</Button>
				<Button variant="secondary" disabled={busy} onClick={() => run(() => finishVendor(false))}>{copy.savingDiscard ?? 'Discard'}</Button>
			</>}
			{attachedSelection && parameters && <TracktionEffectParameters parameters={parameters.parameters} disabled={busy || blocked}
				title={text.pluginParametersTitle} empty={text.pluginParametersUnavailable} applyLabel={copy.applyEffect ?? 'Apply effect'}
				onApply={changes => run(async () => {
					await parameters.apply(changes);
					if (mounted.current) setParameters(null);
				})} />}
			{error && <p role="alert">{error}</p>}
		</div>
	</AudioEditorDialogShell>;
}
