/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton, EditorDisclosureTrigger, EditorInput, EditorTextarea } from '../EditorNativeControls.tsx';
import { useState, type ComponentProps } from 'react';
import type { PhotoLibraryMetadataPatchV1, PhotoLibraryMetadataSnapshotV1 } from '../../photo-library-session-port-v1.ts';
import { useLightscaperEditorCopy as useSiteCopy } from './use-lightscaper-editor-copy.ts';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import PhotoMetadataReadFacts from './PhotoMetadataReadFacts.tsx';

interface Props {
	readonly locale: string;
	readonly snapshot: PhotoLibraryMetadataSnapshotV1 | null;
	readonly busy: boolean;
	readonly error: string | null;
	readonly onClose: () => void;
	readonly onSave: (photoId: string, revision: number, changes: PhotoLibraryMetadataPatchV1) => void;
}

export default function PhotoMetadataDialog(props: Props) {
	const copy = useSiteCopy(props.locale);
	const snapshot = props.snapshot;
	return <AudioEditorDialogShell title={copy.photoEditMetadata} onClose={props.onClose}
		className="lightscaper-dialog" overlayClassName="lightscaper-dialog-backdrop"
		initialFocus="input[name=fileName]" closeOnOutside={false}>
		{props.error && <p role="alert">{props.error}</p>}
		{!snapshot && props.busy && <p role="status">{copy.photoWorking}</p>}
		{snapshot && <form onSubmit={event => {
			event.preventDefault();
			if (props.busy) return;
			const fields = new FormData(event.currentTarget);
			const text = (key: string) => String(fields.get(key) ?? '');
			const local = text('captureLocal'), offset = text('captureOffset');
			const captureLocal = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(local) ? `${local}:00` : local;
			props.onSave(snapshot.photoId, snapshot.revision, { fileName: text('fileName'), title: text('title'), caption: text('caption'),
				creator: text('creator'), copyright: text('copyright'), location: text('location'),
				captureTime: captureLocal ? { local: captureLocal, offsetMinutes: offset === '' ? null : Number(offset) } : null });
		}}>
			<fieldset key={`${snapshot.photoId}:${String(snapshot.revision)}`} disabled={props.busy}>
				{([['fileName', copy.photoFileName], ['title', copy.photoMetadataTitle], ['creator', copy.photoCreator], ['location', copy.photoLocation]] as const)
					.map(([key, label]) => <label key={key}>{label}<EditorInput name={key} autoFocus={key === 'fileName'} required={key === 'fileName'}
						maxLength={key === 'fileName' ? 256 : 16_384} defaultValue={snapshot.metadata[key]} /></label>)}
				{([['caption', copy.photoCaption], ['copyright', copy.photoCopyright]] as const).map(([key, label]) =>
					<label key={key}>{label}<EditorTextarea name={key} maxLength={16_384} defaultValue={snapshot.metadata[key]} /></label>)}
				<label>{copy.photoCaptureTime}<EditorInput name="captureLocal" type="datetime-local" step="0.001"
					defaultValue={snapshot.metadata.captureTime?.local ?? ''} /></label>
				<label>{copy.photoCaptureOffset}<EditorInput name="captureOffset" type="number" min={-840} max={840} step={1}
					defaultValue={snapshot.metadata.captureTime?.offsetMinutes ?? ''} /></label>
			</fieldset>
			<PhotoMetadataReadFacts snapshot={snapshot} copy={copy} locale={props.locale} />
			<OriginalMetadataDisclosure key={snapshot.photoId} snapshot={snapshot} copy={copy} locale={props.locale} />
			<div className="lightscaper-dialog-actions"><EditorButton type="submit" disabled={props.busy}>{copy.photoSaveMetadata}</EditorButton>
				<EditorButton type="button" onClick={props.onClose}>{copy.photoCloseMetadata}</EditorButton></div>
		</form>}
		{!snapshot && !props.busy && <EditorButton type="button" onClick={props.onClose}>{copy.photoCloseMetadata}</EditorButton>}
	</AudioEditorDialogShell>;
}

function OriginalMetadataDisclosure(props: ComponentProps<typeof PhotoMetadataReadFacts>) {
	const [open, setOpen] = useState(false);
	return <details onToggle={event => { setOpen(event.currentTarget.open); }}>
		<EditorDisclosureTrigger>{props.copy.photoOriginalMetadata}</EditorDisclosureTrigger>
		{open && <PhotoMetadataReadFacts {...props} source />}
	</details>;
}
