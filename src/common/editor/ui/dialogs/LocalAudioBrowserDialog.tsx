/* SPDX-License-Identifier: AGPL-3.0-only */

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import { Icon } from '@soundscaper/design-system/Icon';
import { LOCAL_AUDIO_BROWSER_COPY } from '../../../i18n/editor-local-audio-browser-copy.ts';
import { resolveEditorCopyScope } from '../../../i18n/editor-copy-scope.ts';
import { selectAudioEditorEditBlock, type AudioEditorEditBlockingSnapshot } from '../../edit-blocking.ts';
import type { LocalAudioFileEntry, LocalAudioFolder } from '../../controller/import/local-audio-browser.ts';
import { beginLocalAudioDrag } from '../../controller/import/local-audio-drag.ts';
import { withWebFileLoadLimitContext } from '../../web-file-limit-failure.ts';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import { AudioEditorListeningPreview } from '../audio-editor-listening-preview.tsx';
import { formatLocalizedTemplate } from '../localization-template.ts';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';
import { useLocalAudioFolders } from './useLocalAudioFolders.ts';
import './local-audio-browser.css';

interface Props {
	readonly controller: {
		readonly project?: Readonly<{ id?: string }> | null;
		readonly actions: { readonly project: { importFiles(files: readonly File[], placement: { destination: 'timeline' }): unknown } };
	};
	readonly snapshot: AudioEditorEditBlockingSnapshot & { readonly project?: Readonly<{ id?: string }> | null };
	readonly copy: Readonly<Record<string, unknown>>;
	readonly onClose: () => void;
}

export default function LocalAudioBrowserDialog({ controller, snapshot, copy: hostCopy, onClose }: Props) {
	const copy = resolveEditorCopyScope('localAudioBrowser', LOCAL_AUDIO_BROWSER_COPY, hostCopy);
	const browser = useLocalAudioFolders(copy);
	const stopDrag = useRef<(() => void) | null>(null);
	const pendingImport = useRef(false);
	const [selected, setSelected] = useState<{ folder: LocalAudioFolder; entry: LocalAudioFileEntry } | null>(null);
	const current = selected && selected.folder === browser.folder ? selected.entry : null;
	const [adding, setAdding] = useState(false);
	const blocked = selectAudioEditorEditBlock(snapshot).blocked || !snapshot.project;
	useEffect(() => () => { stopDrag.current?.(); }, []);
	const add = async (entry: LocalAudioFileEntry) => {
		if (blocked || pendingImport.current) return;
		pendingImport.current = true; setAdding(true); browser.setError('');
		const session = editorProjectEditSessionKey(controller, snapshot.project?.id);
		try {
			const file = await entry.file();
			if (session !== editorProjectEditSessionKey(controller, controller.project?.id)) return;
			await withWebFileLoadLimitContext(() => controller.actions.project.importFiles([file], { destination: 'timeline' }));
		} catch { browser.setError(copy.importFailed); }
		finally { pendingImport.current = false; setAdding(false); }
	};
	return <AudioEditorDialogShell title={copy.title} width={330} modal={false} draggable closeOnOutside={false}
		overlayDataAttributes={{ 'data-local-audio-browser-overlay': true }}
		className="audio-editor-local-audio-browser" onClose={onClose}>
		<div className="audio-editor-local-audio-browser__body">
			<div className="audio-editor-local-audio-browser__header">
				<Button disabled={browser.choosing} onClick={() => { void browser.chooseFolder(); }}>{copy.chooseFolder}</Button>
				{browser.folder && <Button variant="secondary" disabled={!browser.canFavorite}
					onClick={() => { void browser.toggleFavorite(); }}>{browser.favorite ? copy.unfavoriteFolder : copy.favoriteFolder}</Button>}
			</div>
			<input ref={browser.inputRef} type="file" hidden multiple {...{ webkitdirectory: '' }}
				onChange={event => { browser.receiveSelection(event.currentTarget.files); event.currentTarget.value = ''; }} />
			{Boolean(browser.favorites?.length) && <details open>
				<summary>{copy.favorites}</summary>
				<ul className="audio-editor-local-audio-browser__list">{browser.favorites?.map(favorite => {
					const name = favorite.path.join(' / ');
					return <li key={favorite.id} className="audio-editor-local-audio-browser__favorite">
						<button type="button" disabled={browser.choosing} onClick={() => { void browser.openFavorite(favorite); }}>{name}</button>
						<button type="button" aria-label={formatLocalizedTemplate(copy.unfavoriteNamedFolder, { name })}
							disabled={browser.saving} onClick={() => { void browser.removeFavorite(favorite.id); }}><Icon name="close" size={12} /></button>
					</li>;
				})}</ul>
			</details>}
			{browser.folder && <>
				<nav aria-label={copy.folderPath}>{browser.folders.map((folder, index) =>
					<button type="button" key={index} aria-current={folder === browser.folder ? 'location' : undefined}
						onClick={() => browser.navigate(browser.folders.slice(0, index + 1))}>{folder.name}</button>)}</nav>
				{!browser.entries ? <p role="status">{copy.loadingFolder}</p>
					: browser.entries.length === 0 ? <p>{copy.folderEmpty}</p>
						: <ul className="audio-editor-local-audio-browser__list audio-editor-local-audio-browser__files" aria-label={copy.folderContents}>
							{browser.entries.map(entry => <li key={entry.name}>{entry.kind === 'folder'
								? <button type="button" className="audio-editor-local-audio-browser__folder"
									onClick={() => browser.navigate([...browser.folders, entry.folder])}><Icon name="chevron-right" size={14} />{entry.name}</button>
								: <button type="button" aria-pressed={current === entry} draggable={!blocked}
									onClick={() => { if (browser.folder) setSelected({ folder: browser.folder, entry }); }}
									onDragStart={event => {
										stopDrag.current?.();
										event.dataTransfer.effectAllowed = 'copy';
										stopDrag.current = beginLocalAudioDrag(event.dataTransfer, entry.file);
									}}
									onDragEnd={() => { stopDrag.current?.(); stopDrag.current = null; }}>{entry.name}</button>}</li>)}
						</ul>}
			</>}
			{current && <>
				<LocalAudioPreview key={current.name} entry={current} label={formatLocalizedTemplate(copy.preview, { name: current.name })}
					unavailable={copy.previewUnavailable} />
				<Button disabled={blocked || adding} onClick={() => { void add(current); }}>{copy.addToTimeline}</Button>
			</>}
			{browser.notice && <p role="status">{browser.notice}</p>}
			{browser.error && <p role="alert" className="audio-editor-field-error">{browser.error}</p>}
		</div>
	</AudioEditorDialogShell>;
}

function LocalAudioPreview({ entry, label, unavailable }: { readonly entry: LocalAudioFileEntry; readonly label: string; readonly unavailable: string }) {
	const [url, setUrl] = useState('');
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let mounted = true;
		let objectUrl = '';
		void entry.file().then(file => {
			if (!mounted) return;
			objectUrl = URL.createObjectURL(file);
			setUrl(objectUrl);
		}).catch(() => { if (mounted) setFailed(true); });
		return () => { mounted = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
	}, [entry]);
	if (failed) return <p role="status">{unavailable}</p>;
	return url ? <AudioEditorListeningPreview aria-label={label} controls preload="metadata" src={url} onError={() => setFailed(true)} /> : null;
}
