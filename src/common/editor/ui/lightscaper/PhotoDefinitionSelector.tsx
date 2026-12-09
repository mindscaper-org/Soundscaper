/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton } from '../EditorNativeControls.tsx';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PhotoLibraryDefinitionKindV1, PhotoLibraryDefinitionPageRequestV1, PhotoLibraryDefinitionPageV1, PhotoLibraryDefinitionRowV1 } from '../../photo-library-session-port-v1.ts';

export interface PhotoDefinitionSelectorCopyV1 {
	readonly photoDefinitionRoot: string;
	readonly photoDefinitionUp: string;
	readonly photoDefinitionNext: string;
	readonly photoDefinitionReload: string;
	readonly photoDefinitionChoose: string;
	readonly photoDefinitionOpen: string;
	readonly photoDefinitionClear: string;
	readonly photoDefinitionSelected: string;
	readonly photoDefinitionEmpty: string;
	readonly photoDefinitionFailed: string;
	readonly photoWorking: string;
}

export interface PhotoDefinitionSelectorPropsV1 {
	readonly kind: PhotoLibraryDefinitionKindV1;
	readonly selectedId: string | null;
	readonly copy: PhotoDefinitionSelectorCopyV1;
	readonly readPage: (request: PhotoLibraryDefinitionPageRequestV1) => Promise<PhotoLibraryDefinitionPageV1>;
	readonly onSelect: (row: PhotoLibraryDefinitionRowV1 | null) => void;
}

/** A kind change starts at Root; only an explicitly mounted selector requests definitions. */
export default function PhotoDefinitionSelector(props: PhotoDefinitionSelectorPropsV1) {
	return <DefinitionScope key={props.kind} {...props} />;
}

function DefinitionScope({ kind, selectedId, copy, readPage, onSelect }: PhotoDefinitionSelectorPropsV1) {
	const [scope, setScope] = useState({ parentId: null as string | null, cursor: null as string | null, reload: 0 });
	const [page, setPage] = useState<PhotoLibraryDefinitionPageV1 | null>(null);
	const [busy, setBusy] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const section = useRef<HTMLElement>(null);
	const firstChoice = useRef<HTMLButtonElement>(null);
	const up = useRef<HTMLButtonElement>(null), reload = useRef<HTMLButtonElement>(null);
	const navigationFocus = useRef<Element | null>(null);
	useEffect(() => {
		const controller = new AbortController(); let live = true;
		void Promise.resolve().then(async () => {
			if (!live) return;
			setBusy(true); setPage(null); setError(null);
			try {
				const next = await readPage({ kind, ...(kind === 'collection' ? {} : { parentId: scope.parentId }),
					selectedId, cursor: scope.cursor, signal: controller.signal });
				if (live && !controller.signal.aborted) setPage(next);
			} catch (failure) { if (live && !controller.signal.aborted) setError(message(failure, copy.photoDefinitionFailed)); }
			finally { if (live) setBusy(false); }
		});
		return () => { live = false; controller.abort(); };
	}, [kind, selectedId, readPage, scope, copy.photoDefinitionFailed]);
	useLayoutEffect(() => {
		const document = section.current?.ownerDocument, previous = navigationFocus.current;
		if (busy || !document || !previous) return;
		navigationFocus.current = null;
		const active = document.activeElement;
		if (active && active !== previous && active !== document.body) return;
		const target = firstChoice.current ?? (page?.parent ? up.current : reload.current);
		target?.focus();
	}, [busy, page, error]);
	const navigate = (parentId: string | null, cursor: string | null = null) => {
		const picker = section.current, active = picker?.ownerDocument.activeElement;
		navigationFocus.current = active && picker?.contains(active) ? active : null;
		setScope(previous => ({ parentId, cursor, reload: previous.reload + 1 }));
	};
	return <section ref={section} aria-busy={busy} data-definition-selector={kind}>
		{error && <p role="alert">{error}</p>}
		{busy && <p role="status">{copy.photoWorking}</p>}
		{page?.selected && <p>{copy.photoDefinitionSelected}: {page.selected.name}</p>}
		{page?.parent && <p data-definition-parent>{page.parent.name}</p>}
		<div className="lightscaper-dialog-actions">
			{kind !== 'collection' && <>
				<EditorButton type="button" disabled={busy || scope.parentId === null} data-definition-root onClick={() => { navigate(null); }}>{copy.photoDefinitionRoot}</EditorButton>
				<EditorButton ref={up} type="button" disabled={busy || !page?.parent} data-definition-up onClick={() => { navigate(page?.parent?.parentId ?? null); }}>{copy.photoDefinitionUp}</EditorButton>
			</>}
			<EditorButton type="button" disabled={busy || !page?.cursor} data-definition-next onClick={() => { navigate(scope.parentId, page?.cursor ?? null); }}>{copy.photoDefinitionNext}</EditorButton>
			<EditorButton ref={reload} type="button" disabled={busy} data-definition-reload onClick={() => { navigate(scope.parentId); }}>{copy.photoDefinitionReload}</EditorButton>
			<EditorButton type="button" disabled={busy || selectedId === null} onClick={() => { onSelect(null); }}>{copy.photoDefinitionClear}</EditorButton>
		</div>
		{page && page.rows.length === 0 && <p>{copy.photoDefinitionEmpty}</p>}
		{page && <ul>{page.rows.map((row, index) => <li key={row.id} data-definition-id={row.id}>
			<EditorButton ref={index === 0 ? firstChoice : null} type="button" aria-pressed={selectedId === row.id} data-definition-choose={row.id}
				onClick={() => { onSelect(row); }}>{copy.photoDefinitionChoose}: {row.name}</EditorButton>
			{row.kind !== 'collection' && <EditorButton type="button" data-definition-open={row.id}
				onClick={() => { navigate(row.id); }}>{copy.photoDefinitionOpen}: {row.name}</EditorButton>}
		</li>)}</ul>}
	</section>;
}

function message(failure: unknown, fallback: string): string {
	const property = failure && typeof failure === 'object' ? Object.getOwnPropertyDescriptor(failure, 'message') : undefined;
	return property && Object.hasOwn(property, 'value') && typeof property.value === 'string'
		? property.value.slice(0, 2_048) : fallback;
}
