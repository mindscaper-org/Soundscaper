/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton, EditorDisclosureTrigger, EditorInput, EditorSelect } from '../EditorNativeControls.tsx';
import { useEffect, useRef, useState } from 'react';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import { photoDevelopSettingsCopy } from '../../../i18n/lightscaper-develop-settings-copy.ts';
import type { ImageDevelopSelectionV1 } from '../../imaging/image-develop-settings-contract-v1.ts';
import PhotoDevelopSettingsPickerV2 from './PhotoDevelopSettingsPickerV2.tsx';
import PhotoDevelopQuickSettings from './PhotoDevelopQuickSettings.tsx';
import PhotoDevelopLocalAdjustmentsMenuV1 from './PhotoDevelopLocalAdjustmentsMenuV1.tsx';

import type { PhotoDevelopSettingsMenuPropsV2 } from './PhotoDevelopSettingsMenuV2.tsx';
import type { PhotoDevelopSettingsMenuPropsCurrentV1 } from './PhotoDevelopSettingsMenuCurrentV1.tsx';
import type { ImageDevelopSelectionV4 } from '../../imaging/image-develop-settings-contract-v4.ts';
import PhotoDevelopInputQualityMenuCurrentV1 from './PhotoDevelopInputQualityMenuCurrentV1.tsx';
import PhotoDevelopSettingsPickerCurrentV1 from './PhotoDevelopSettingsPickerCurrentV1.tsx';
import { photoDevelopRawDevelopmentCopy } from '../../../i18n/lightscaper-raw-development-copy.ts';
import { photoDevelopSoftProofCopy } from '../../../i18n/lightscaper-develop-soft-proof-copy.ts';
import { photoDevelopPreviewRendererCopy } from '../../../i18n/lightscaper-develop-preview-renderer-copy.ts';

type Props = (PhotoDevelopSettingsMenuPropsV2 & Readonly<{ profile: 'legacy2' }>)
	| (PhotoDevelopSettingsMenuPropsCurrentV1 & Readonly<{ profile: 'current3' }>);
type Mode = 'copy' | 'sync' | 'auto' | 'quick' | 'presets';
type Entry = Readonly<{ mode: Mode; priorBatch: Props['snapshot']['batch'] }>;

export default function PhotoDevelopSettingsMenuKernelV1(props: Props) {
	if (props.profile !== 'legacy2' && props.profile !== 'current3') throw new TypeError('Unknown fixed Develop settings menu profile.');
	const { owner, snapshot, source } = props, messages = photoDevelopSettingsCopy(props.locale, props.profile);
	const [entry, setEntry] = useState<Entry | null>(null);
	const defaultSelection = (): ImageDevelopSelectionV1 | ImageDevelopSelectionV4 => ({ effectTypes: 'all', geometry: true, localAdjustments: true,
		...(props.profile === 'current3' ? { repairs: true, rawDevelopment: true } : {}) });
	const [selection, setSelection] = useState(defaultSelection);
	const [copyFailed, setCopyFailed] = useState(false);
	const [presetName, setPresetName] = useState(''), [presetId, setPresetId] = useState('');
	const [writePending, setWritePending] = useState(false);
	const active = useRef(entry), live = useRef(true), owned = useRef(owner), writing = useRef<object | null>(null); owned.current = owner;
	useEffect(() => { live.current = true; active.current = null; setEntry(null); return () => { live.current = false; active.current = null; }; }, [owner]);
	const latest = useRef(props); latest.current = props;
	const current = () => live.current && owned.current === owner && props.isCurrent();
	const invoke = (method: 'copy' | 'paste' | 'sync' | 'relative' | 'armAutoSync' | 'listPresets' | 'savePreset' | 'applyPreset' | 'renamePreset' | 'deletePreset', ...args: unknown[]) => Reflect.apply(owner[method], owner, args) as Promise<unknown>;
	const dialogCurrent = () => current() && entry !== null && active.current === entry;
	const interactive = () => latest.current === props && dialogCurrent() && owner.snapshot() === snapshot;
	const busy = props.disabled || snapshot.busy || writePending;
	const run = (action: () => Promise<unknown>, refresh = false) => {
		if (latest.current !== props || !current() || owner.snapshot() !== snapshot || busy || writing.current) return;
		if (props.profile === 'current3' && refresh) {
			const token = {}, selectedEntry = active.current; writing.current = token; setWritePending(true);
			const admitted = () => current() && writing.current === token && active.current === selectedEntry;
			void Promise.resolve().then(() => Reflect.apply(props.withWritePreviewRetirement, props, [action, admitted]) as Promise<unknown>)
				.catch(() => undefined).finally(() => { if (writing.current === token) { writing.current = null; setWritePending(false); } });
		} else void action().then(async result => { if (result && refresh && current()) await props.onChanged(); }).catch(() => undefined);
	};
	const open = (mode: Mode) => {
		if (latest.current !== props || !current() || owner.snapshot() !== snapshot || busy || writing.current || active.current) return;
		const next = Object.freeze({ mode, priorBatch: snapshot.batch }); active.current = next; setEntry(next);
		setSelection(defaultSelection()); setCopyFailed(false);
		if (mode === 'presets') run(() => invoke('listPresets', source.catalogId));
	};
	const close = () => { if (!dialogCurrent()) return; active.current = null; setEntry(null); };
	const menu = snapshot.presets?.catalogId === source.catalogId ? snapshot.presets : null;
	const selected = menu?.presets.find(preset => preset.id === presetId);
	const modes = { copy: messages.copy, sync: messages.sync, auto: messages.auto, quick: messages.quick, presets: messages.presets };
	const batchInDialog = entry?.mode === 'quick' || entry?.mode === 'sync';
	const batch = snapshot.batch && <section aria-label={messages.batch}><h3>{messages.batch}</h3><p role="status">{messages[snapshot.batch.completion]}</p>
		<ul>{snapshot.batch.outcomes.map(outcome => <li key={outcome.photoId}>{outcome.photoId}: {outcome.status === 'not-attempted' ? messages.notAttempted : messages[outcome.status]}</li>)}</ul>
		{snapshot.batch.notices.includes('cleanup-failed') && <p role="status">{messages.cleanup}</p>}
		{snapshot.notice && <p role="status">{messages.refresh}</p>}
	</section>;
	return <>
		<details className="lightscaper-develop-settings-menu"><EditorDisclosureTrigger>{messages.menu}</EditorDisclosureTrigger>
			{props.profile === 'current3' && props.inputQuality && <PhotoDevelopInputQualityMenuCurrentV1 {...props.inputQuality} locale={props.locale} disabled={busy} isCurrent={() => current() && !active.current} />}
			{props.profile === 'current3' && props.previewRenderer && <EditorButton type="button" disabled={busy} onClick={() => {
				if (current() && !active.current) props.previewRenderer?.onOpen();
			}}>{photoDevelopPreviewRendererCopy(props.locale).menu}</EditorButton>}
			{props.profile === 'current3' && props.softProof && <EditorButton type="button" disabled={busy} onClick={() => {
				if (current() && !active.current) props.softProof?.onOpen();
			}}>{photoDevelopSoftProofCopy(props.locale).menu}</EditorButton>}
			{props.profile === 'current3' && props.rawDevelopment && <EditorButton type="button" disabled={busy} onClick={() => {
				if (current() && !active.current) props.rawDevelopment?.onOpen();
			}}>{photoDevelopRawDevelopmentCopy(props.locale).menu}</EditorButton>}
			<PhotoDevelopLocalAdjustmentsMenuV1 locale={props.locale} disabled={busy} isCurrent={() => current() && !active.current}
				resolution={props.resolution} localAdjustments={props.localAdjustments} repairs={props.repairs} />
			<EditorButton type="button" disabled={busy} onClick={() => { open('copy'); }}>{messages.copy}</EditorButton>
			<EditorButton type="button" disabled={busy || props.dirty || !snapshot.clipboard} onClick={() => { run(() => invoke('paste', source, messages.pasteLabel), true); }}>{messages.paste}</EditorButton>
			<EditorButton type="button" disabled={busy || props.dirty || props.selectedIds.filter(id => id !== source.photoId).length === 0} onClick={() => { open('sync'); }}>{messages.sync}</EditorButton>
			<EditorButton type="button" disabled={busy || props.dirty || props.selectedIds.filter(id => id !== source.photoId).length === 0} onClick={() => { open('auto'); }}>{messages.auto}</EditorButton>
			{snapshot.autoSync && <EditorButton type="button" disabled={busy} onClick={() => { if (current()) owner.clearAutoSync(); }}>{messages.stopAuto}</EditorButton>}
			<EditorButton type="button" disabled={busy || props.dirty || props.selectedIds.length === 0} onClick={() => { open('quick'); }}>{messages.quick}</EditorButton>
			<EditorButton type="button" disabled={busy} onClick={() => { open('presets'); }}>{messages.presets}</EditorButton>
		</details>
		{snapshot.autoSync && <p role="status">{messages.autoActive} {snapshot.autoSyncTargetCount}</p>}
		{snapshot.clipboard && <p role="status">{messages.copied}</p>}
		{!entry && snapshot.error && <p role="alert">{messages.actionFailed}</p>}
		{!batchInDialog && batch}
		{snapshot.presetReceipt && <p role="status">{messages.presetSaved}{snapshot.presetReceipt.notices.includes('cleanup-failed') && ` ${messages.cleanup}`}</p>}
		{entry && <AudioEditorDialogShell title={modes[entry.mode]} onClose={close} className="lightscaper-dialog lightscaper-develop-settings-dialog"
			overlayClassName="lightscaper-dialog-backdrop" closeOnOutside={false}>
			{snapshot.busy && <p role="status">{messages.working}</p>}
			<p>{messages.selected}: {props.selectedIds.length}</p><p>{messages.targetPolicy}</p>
			{entry.mode === 'quick' && props.quickActiveVersionName && props.selectedIds.includes(source.photoId)
				&& <p>{messages.quickActiveVersion}: {props.quickActiveVersionName}</p>}
			{(snapshot.error || entry.mode === 'copy' && copyFailed) && <p role="alert">{messages.actionFailed}</p>}
			{batchInDialog && snapshot.batch !== entry.priorBatch && batch}
			{entry.mode !== 'quick' && (props.profile === 'current3'
				? <PhotoDevelopSettingsPickerCurrentV1 value={selection as ImageDevelopSelectionV4} disabled={busy} messages={messages} isCurrent={interactive} onChange={setSelection} />
				: <PhotoDevelopSettingsPickerV2 value={selection} disabled={busy} messages={messages} isCurrent={interactive} onChange={setSelection} />)}
			{entry.mode === 'copy' && <EditorButton type="button" disabled={busy} onClick={() => {
				if (!dialogCurrent()) return;
				run(async () => {
					setCopyFailed(false);
					const acknowledged = await invoke('copy', source, selection);
					if (!dialogCurrent()) return;
					if (acknowledged) close(); else setCopyFailed(true);
				});
			}}>{messages.confirmCopy}</EditorButton>}
			{entry.mode === 'sync' && <EditorButton type="button" disabled={busy || props.dirty} onClick={() => {
				if (dialogCurrent()) run(() => invoke('sync', source, props.selectedIds, selection, messages.syncLabel), true);
			}}>{messages.confirmSync}</EditorButton>}
			{entry.mode === 'auto' && <><p>{messages.autoPolicy}</p><EditorButton type="button" disabled={busy || props.dirty} onClick={() => {
				if (!dialogCurrent()) return; run(async () => { await invoke('armAutoSync', source, props.selectedIds, selection); close(); });
			}}>{messages.confirmAuto}</EditorButton></>}
			{entry.mode === 'quick' && <PhotoDevelopQuickSettings messages={messages} disabled={busy || props.dirty} isCurrent={dialogCurrent}
				onApply={(type, changes) => { if (dialogCurrent()) run(() => invoke('relative', source.catalogId, props.selectedIds, type, changes, messages.quickLabel), true); }} />}
			{entry.mode === 'presets' && <>
				<label>{messages.choosePreset}<EditorSelect aria-label={messages.choosePreset} value={presetId} disabled={busy} onChange={event => { if (interactive()) setPresetId(event.currentTarget.value); }}>
					<option value="">{messages.noPreset}</option>{menu?.presets.map(preset => <option key={preset.id} value={preset.id}>{preset.name} ({preset.scope === 'full' ? messages.full : messages.partial})</option>)}</EditorSelect></label>
				<label>{messages.presetName}<EditorInput aria-label={messages.presetName} value={presetName} maxLength={256} disabled={busy}
					onChange={event => { if (interactive()) setPresetName(event.currentTarget.value); }} /></label>
				<EditorButton type="button" disabled={busy || !menu || !presetName.trim() || menu.presets.length >= 16} onClick={() => {
					if (dialogCurrent()) run(() => invoke('savePreset', source, selection, presetName));
				}}>{messages.savePreset}</EditorButton>
				<EditorButton type="button" disabled={busy || props.dirty || !selected} onClick={() => {
					if (dialogCurrent() && selected && menu) run(() => invoke('applyPreset', source, selected.id, menu.revision, messages.presetLabel), true);
				}}>{messages.applyPreset}</EditorButton>
				<EditorButton type="button" disabled={busy || !selected || !presetName.trim()} onClick={() => {
					if (dialogCurrent() && selected && menu) run(() => invoke('renamePreset', source.catalogId, selected.id, menu.revision, presetName));
				}}>{messages.renamePreset}</EditorButton>
				<EditorButton type="button" disabled={busy || !selected} onClick={() => {
					if (dialogCurrent() && selected && menu) run(() => invoke('deletePreset', source.catalogId, selected.id, menu.revision));
				}}>{messages.deletePreset}</EditorButton>
				<EditorButton type="button" disabled={busy} onClick={() => { if (dialogCurrent()) run(() => invoke('listPresets', source.catalogId)); }}>{messages.reloadPresets}</EditorButton>
			</>}
		<EditorButton type="button" disabled={!snapshot.busy} onClick={() => { if (dialogCurrent() && owner.snapshot() === snapshot) void owner.cancel(); }}>{messages.cancel}</EditorButton>
			<EditorButton type="button" onClick={close}>{messages.close}</EditorButton>
		</AudioEditorDialogShell>}
	</>;
}
