/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton, EditorInput } from '../EditorNativeControls.tsx';
import { useContext, useSyncExternalStore, useEffect, useRef, useState } from 'react';
import type { PhotoLibraryRestoreCopyV1 } from '../../../i18n/lightscaper-restore-copy.ts';
import type { PhotoLibraryRestoreReceiptV1 } from '../../photo-library-restore-port-v1.ts';
import { LightscaperPhotoBackendContextCurrentV1 } from './photo-library-backend-context-current-v1.ts';
import { lightscaperPhotoLinkedCopyCurrentV1 } from '../../../i18n/lightscaper-photo-linked-copy-current-v1.ts';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import './photo-catalog-restore.css';

export interface PhotoCatalogRestoreDialogPropsV1 {
	readonly locale: string;
	readonly copy: PhotoLibraryRestoreCopyV1;
	readonly ready: boolean;
	readonly busy: boolean;
	readonly cancelling: boolean;
	readonly cancelled: boolean;
	readonly receipt: Readonly<PhotoLibraryRestoreReceiptV1> | null;
	readonly error: string | null;
	readonly selectedFile?: File | null;
	readonly onRestore: (file: File) => Promise<Readonly<PhotoLibraryRestoreReceiptV1> | null>;
	readonly onCancel: () => Promise<void>;
	readonly onClose: () => void;
}

/** Closing hides presentation only; explicit Cancel belongs to the stable restore owner. */
export default function PhotoCatalogRestoreDialog(props: PhotoCatalogRestoreDialogPropsV1) {
	const [file, setFile] = useState<File | null>(props.selectedFile ?? null), { copy: messages, receipt } = props;
	const previousSelection = useRef(props.selectedFile ?? null);
	useEffect(() => {
		const previous = previousSelection.current, next = props.selectedFile ?? null;
		previousSelection.current = next;
		if (previous !== next) setFile(current => current === previous ? next : current);
	}, [props.selectedFile]);
	const live = useRef(true);
	useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
	const close = () => { if (!live.current) return; live.current = false; props.onClose(); };
	const number = new Intl.NumberFormat(props.locale);
	const summary = receipt ? messages.summary.replace('{photos}', number.format(receipt.photoCount)).replace('{stacks}', number.format(receipt.stackCount))
		.replace('{filters}', number.format(receipt.savedCollectionCount)).replace('{originals}', number.format(receipt.originalCount)).replace('{bytes}', number.format(receipt.originalByteLength)) : null;
	return <AudioEditorDialogShell title={messages.title} onClose={close} initialFocus="[data-photo-restore-file]"
		className="lightscaper-dialog" overlayClassName="lightscaper-dialog-backdrop" closeOnOutside={false}>
		<div data-photo-restore-dialog className="lightscaper-catalog-restore">
			<p>{messages.description}</p><NativeRestorePolicy locale={props.locale} />
			<label>{messages.file}<EditorInput data-photo-restore-file type="file" accept=".liscape,.sscape,.fscape,.scape" disabled={props.busy}
				onChange={event => { if (live.current && !props.busy) setFile(event.currentTarget.files?.[0] ?? null); }} /></label>
			{file && <p data-photo-restore-selected-file>{file.name}</p>}
			{props.busy && <p role="status">{messages.working}</p>}
			{props.cancelled && !props.busy && <p role="status">{messages.cancelled}</p>}
			{props.error && <p role="alert">{props.error}</p>}
			{receipt && <div data-photo-restore-receipt role="status">
				<p>{messages.acknowledged.replace('{name}', receipt.catalogName)}</p><p>{summary}</p>
				{receipt.notices.includes('cleanup-failed') && <p>{messages.cleanupFailed}</p>}
				{receipt.notices.includes('publication-reconciled') && <p>{messages.publicationReconciled}</p>}
			</div>}
			<div className="lightscaper-catalog-restore-actions">
				<EditorButton data-photo-restore-start type="button" disabled={!props.ready || props.busy || !file}
					onClick={() => { if (live.current && file && props.ready && !props.busy) void props.onRestore(file); }}>{messages.restore}</EditorButton>
				<EditorButton data-photo-restore-cancel type="button" disabled={!props.busy || props.cancelling}
					onClick={() => { if (live.current && props.busy && !props.cancelling) void props.onCancel(); }}>{messages.cancel}</EditorButton>
				<EditorButton data-photo-restore-close type="button" onClick={close}>{messages.close}</EditorButton>
			</div>
		</div>
	</AudioEditorDialogShell>;
}

function NativeRestorePolicy({locale}:Readonly<{locale:string}>){const owner=useContext(LightscaperPhotoBackendContextCurrentV1);return owner?<NativePolicy owner={owner} locale={locale}/>:null;}
function NativePolicy({owner,locale}:Readonly<{owner:import('../../controller/composition/lightscaper-photo-backend-switch-current-v1.ts').LightscaperPhotoBackendSwitchCurrentV1;locale:string}>){
	const snapshot=useSyncExternalStore(owner.subscribe,owner.snapshot,owner.snapshot);return snapshot.backend==='native'?<p data-photo-linked-restore-policy>{lightscaperPhotoLinkedCopyCurrentV1(locale).photoLinkedManagedCopies}</p>:null;
}
