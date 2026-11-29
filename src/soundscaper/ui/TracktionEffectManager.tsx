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

type Controller = TracktionEffectAuthoringController & Readonly<{ subscribe(listener: () => void): () => void }>;
type Authoring = ReturnType<typeof createTracktionEffectAuthoring>;
type Presentation = Readonly<{ copy: Readonly<Record<string, string>>; locale: string }>;

export function openTracktionEffectManager(controller: Controller, authoring: Authoring, presentation: Presentation): () => void {
	const parent = document.querySelector('[data-audio-editor]') ?? document.body;
	const restoreFocus = captureNativeProcessingReturnFocus(document);
	const target = authoring.target();
	const container = parent.appendChild(document.createElement('div'));
	const root = createRoot(container);
	let closed = false;
	function close(): void {
		if (closed) return;
		closed = true;
		queueMicrotask(() => { root.unmount(); container.remove(); restoreFocus(); });
	}
	root.render(<EditorComponentCopyProvider {...presentation}>
		<TracktionEffectManagerDialog controller={controller} authoring={authoring} copy={presentation.copy} target={target} close={close} />
	</EditorComponentCopyProvider>);
	return close;
}

function TracktionEffectManagerDialog({ controller, authoring, target, copy, close }: Readonly<{
	controller: Controller;
	authoring: Authoring;
	target: ReturnType<Authoring['target']>;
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
	const [busy, setBusy] = useState(true);
	const [error, setError] = usePresentationFeedback(copy);
	const pending = useRef(true);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		void authoring.catalog().then(value => { if (mounted.current) setChoices(value); })
			.catch((cause: unknown) => { if (mounted.current) setError(feedbackFailure(cause)); })
			.finally(() => { pending.current = false; if (mounted.current) setBusy(false); });
		return () => { mounted.current = false; };
	}, [authoring, setError]);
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
	const blocked = selectAudioEditorEditBlock(snapshot).blocked || sessionKey !== openedSession;
	const dismiss = () => { if (!pending.current) close(); };
	return <AudioEditorDialogShell title={text.pluginManage} width={540} onClose={dismiss} closeOnEscape={!busy} closeOnOutside={!busy}
		footer={<DialogFooter className="audio-editor-dialog-footer"
			rightContent={<Button variant="secondary" onClick={dismiss} disabled={busy}>{copy.close ?? 'Close'}</Button>} />}>
		<div className="kw-audio-editor-dialog__form" aria-busy={busy}>
			<label className="kw-audio-editor-dialog__field">
				<EditorControlLabel>{text.installedPlugins}</EditorControlLabel>
				<select value={choice?.id ?? ''} disabled={busy || !choices.length} onChange={event => setSelected(event.currentTarget.value)}>
					<option value="">{text.choosePlugin}</option>
					{choices.map(({ id, name, vendor, format }) => <option key={id} value={id}>{[name, vendor, format.toUpperCase()].filter(Boolean).join(' · ')}</option>)}
				</select>
			</label>
			<Button variant="secondary" disabled={busy} onClick={() => run(async () => {
				const value = await authoring.scan();
				if (mounted.current) setChoices(value);
			})}>{text.scanPluginFolders}</Button>
			{!busy && choices.length === 0 && <p>{text.noInstalledPlugins}</p>}
			<p>{target?.name || text.selectAudioTrack}</p>
			<Button variant="primary" disabled={busy || blocked || !target || !choice} onClick={() => run(async () => {
				if (target && choice && await target.add(choice.id)) close();
			})}>{copy.addEffect ?? 'Add effect'}</Button>
			{error && <p role="alert">{error}</p>}
		</div>
	</AudioEditorDialogShell>;
}
