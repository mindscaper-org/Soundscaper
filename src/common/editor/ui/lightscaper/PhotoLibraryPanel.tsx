/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton } from '../EditorNativeControls.tsx';
import { DialogHeader } from '@soundscaper/design-system/DialogHeader';
import { useCallback, type KeyboardEvent, type ReactNode } from 'react';
import type { PhotoLibraryImportItemV1, PhotoLibraryPageV1, PhotoLibraryRowV1 } from '../../photo-library-session-port-v1.ts';
import type { usePhotoLibrarySelection } from './use-photo-library-selection.ts';

interface Props {
	readonly title: string;
	readonly empty: string;
	readonly emptyHint?: string;
	readonly loading: string;
	readonly ratingLabel: string;
	readonly flags: Readonly<Record<PhotoLibraryRowV1['flag'], string>>;
	readonly colorLabels: Readonly<Record<PhotoLibraryRowV1['colorLabel'], string>>;
	readonly importedLabel: string;
	readonly failedLabel: string;
	readonly metadataNotice: string;
	readonly page: PhotoLibraryPageV1 | null;
	readonly receipts: readonly PhotoLibraryImportItemV1[];
	readonly selected: string | null;
	readonly selection?: Pick<ReturnType<typeof usePhotoLibrarySelection>, 'selectedIdSet' | 'select' | 'focus' | 'navigate' | 'selectAll' | 'clear' | 'attach'>;
	readonly layout?: 'grid' | 'filmstrip';
	readonly cullingNotice?: string | null;
	readonly busy: boolean;
	readonly error: string | null;
	readonly renderPreview?: (row: PhotoLibraryRowV1) => ReactNode;
	readonly onSelect: (photoId: string) => void;
	readonly onRate: (photoId: string, rating: number) => void;
}

export default function PhotoLibraryPanel(props: Props) {
	const rows = props.page?.rows ?? [];
	const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
		const photoId = rows[index]!.id;
		const modifiers = { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey };
		if (props.selection) {
			if (modifiers.toggle && event.key.toLowerCase() === 'a') {
				event.preventDefault(); props.selection.selectAll(); return;
			}
			if (event.key === 'Escape') { event.preventDefault(); props.selection.clear(); return; }
			if (event.key === ' ' && (modifiers.toggle || modifiers.range)) {
				event.preventDefault(); props.selection.select(photoId, modifiers); return;
			}
			if (props.selection.navigate(photoId, event.key, modifiers) !== null) { event.preventDefault(); return; }
		}
		if (/^[0-5]$/u.test(event.key)) {
			event.preventDefault(); if (!props.busy) props.onRate(photoId, Number(event.key)); return;
		}
		const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? Math.min(rows.length - 1, index + 1)
			: event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? Math.max(0, index - 1)
				: event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null;
		if (next === null) return;
		event.preventDefault(); props.onSelect(rows[next]!.id);
		event.currentTarget.closest('ul')?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
	};
	return <section className="lightscaper-library" data-photo-library="true" data-photo-layout={props.layout ?? 'grid'} aria-label={props.title} aria-busy={props.busy}>
		<DialogHeader os="windows" title={props.title} />
		{props.error && <p role="alert">{props.error}</p>}
		{props.busy && <p role="status">{props.loading}</p>}
		{props.cullingNotice && <p role="status">{props.cullingNotice}</p>}
		{!props.busy && !props.error && rows.length === 0 && <div className="lightscaper-library-empty">
			<p role="status">{props.empty}</p>
			{props.emptyHint && <p>{props.emptyHint}</p>}
		</div>}
		{props.page && <p data-photo-count={props.page.totalCount}>{props.page.catalogName}: {props.page.totalCount}</p>}
		<ul className="lightscaper-photo-grid">
			{rows.map((row, index) => <PhotoLibraryRow key={row.id} row={row} panel={props} onKeyDown={event => { navigate(event, index); }} />)}
		</ul>
		{props.receipts.length > 0 && <ul className="lightscaper-import-results" aria-live="polite">
			{props.receipts.map(receipt => <li key={receipt.index} data-photo-import-status={receipt.status}>
				{receipt.fileName}: {receipt.status === 'imported' ? props.importedLabel : props.failedLabel}
				{receipt.message && <span> — {receipt.message}</span>}
				{receipt.hasMetadataNotices && <span> — {props.metadataNotice}</span>}
			</li>)}
		</ul>}
	</section>;
}

function PhotoLibraryRow({ row, panel, onKeyDown }: Readonly<{
	row: PhotoLibraryRowV1;
	panel: Pick<Props, 'selection' | 'selected' | 'onSelect' | 'renderPreview' | 'ratingLabel' | 'flags' | 'colorLabels'>;
	onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}>) {
	const { id } = row, { selection } = panel, attach = selection?.attach;
	const attachButton = useCallback((button: HTMLButtonElement | null) => { attach?.(id, button); }, [attach, id]);
	return <li>
		<EditorButton type="button" data-photo-id={id} data-photo-flag={row.flag} data-photo-color-label={row.colorLabel}
			aria-pressed={selection ? selection.selectedIdSet.has(id) : panel.selected === id} ref={attachButton}
			onClick={event => {
				if (selection) selection.select(id, { toggle: event.ctrlKey || event.metaKey, range: event.shiftKey });
				else panel.onSelect(id);
			}}
			onFocus={() => { if (selection) selection.focus(id); else panel.onSelect(id); }} onKeyDown={onKeyDown}>
			{panel.renderPreview?.(row)}
			<strong>{row.fileName}</strong>
			<span>{row.width} × {row.height}</span>
			<span>{panel.ratingLabel}: {row.rating}</span>
			{row.flag !== 'unflagged' && <span>{panel.flags[row.flag]}</span>}
			{row.colorLabel !== 'none' && <span>{panel.colorLabels[row.colorLabel]}</span>}
		</EditorButton>
	</li>;
}
