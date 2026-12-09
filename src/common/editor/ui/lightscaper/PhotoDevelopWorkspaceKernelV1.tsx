/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorButton, EditorDisclosureTrigger, EditorInput, EditorSelect } from '../EditorNativeControls.tsx';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import { photoDevelopCopy } from '../../../i18n/lightscaper-develop-copy.ts';
import { usePhotoDevelopForProfileV1, type PhotoDevelopHookLegacyV2, type PhotoDevelopHookCurrentV1 } from './use-photo-develop-kernel-v1.ts';
import PhotoDevelopEffectsV2 from './PhotoDevelopEffectsV2.tsx';
import PhotoDevelopPreviewV2, { type PhotoDevelopPreviewPropsV2 } from './PhotoDevelopPreviewV2.tsx';
import PhotoDevelopSettingsMenuV2 from './PhotoDevelopSettingsMenuV2.tsx';
import PhotoDevelopSettingsMenuCurrentV1 from './PhotoDevelopSettingsMenuCurrentV1.tsx';
import PhotoDevelopGradientDialogV1, { type PhotoDevelopGradientDialogPropsV1 } from './PhotoDevelopGradientDialogV1.tsx';
import PhotoDevelopRangeMaskDialogV1, { type PhotoDevelopRangeMaskDialogPropsV1 } from './PhotoDevelopRangeMaskDialogV1.tsx';

import type { usePhotoDevelopSettingsV2 } from './use-photo-develop-settings-v2.ts';
import type { usePhotoDevelopSettingsCurrentV1 } from './use-photo-develop-settings-current-v1.ts';
import { useCapturedMethod } from './use-lightscaper-captured-method.ts';
import { photoDevelopSettingsCopy } from '../../../i18n/lightscaper-develop-settings-copy.ts';
import { joinPhotoLibraryRetirementV1 } from '../../controller/shared/photo-library-workflow-slot.ts';
import type { ExecutePhotoDevelopV2 } from '../../controller/shared/photo-library-develop-workflow-v2.ts';
import type { PhotoDevelopResolutionV1 } from '../../photo-library-develop-full-resolution-port-v1.ts';
import type { PhotoLibraryCubeLutPortV1 } from '../../photo-library-cube-lut-port-v1.ts';
import type { PhotoLibraryDevelopMaskRasterPortV1 } from '../../photo-library-develop-mask-raster-port-v1.ts';
import { capturePhotoDevelopExecutionContextV2, capturePhotoLibraryDevelopPortV2 } from '../../controller/shared/photo-library-develop-command-v2.ts';
import { photoDevelopBrushMaskCopy } from '../../../i18n/lightscaper-develop-brush-mask-copy.ts';

import { preparePhotoDevelopMaskDisplaySelectionV1, type PhotoDevelopMaskDisplayModeV1 } from '../../photo-develop-mask-display-v1.ts';
import type { ImageDevelopMaskOverlaySelectionV1 } from '../../imaging/image-develop-mask-overlay-v1.ts';
import type { PhotoDevelopWorkspacePropsV2 } from './PhotoDevelopWorkspaceV2.tsx';
import PhotoDevelopPreviewCurrentV1, { type PhotoDevelopPreviewPropsCurrentV1 } from './PhotoDevelopPreviewCurrentV1.tsx';
import PhotoDevelopLocalAdjustmentsMenuV1 from './PhotoDevelopLocalAdjustmentsMenuV1.tsx';
import type { PhotoLibraryDevelopCommandV2, PhotoLibraryDevelopPortV2 } from '../../photo-library-develop-port-v2.ts';
import type { PhotoLibraryDevelopOriginalPortV1 } from '../../photo-library-develop-original-port-v1.ts';
import type { ImageDevelopStateThroughV4 } from '../../imaging/image-develop-state-v4.ts';
import { prepareImageDevelopAuthoringCurrentV1, retainImageDevelopRawDevelopmentCurrentV1 } from '../../imaging/image-develop-authoring-current-v1.ts';
import { normalizeImageDevelopStateV1OrV2 } from '../../imaging/image-develop-state-v2.ts';
import { capturePhotoDevelopExecutionContextCurrentV1 } from '../../controller/shared/photo-library-develop-command-current-v1.ts';
import { capturePhotoLibraryDevelopPortCurrentV1 } from './photo-library-workflow-develop-current-v1.ts';
import type { PhotoLibraryDevelopPortCurrentV1, PhotoLibraryDevelopOriginalCapabilityCurrentV1 } from '../../photo-library-develop-port-current-v1.ts';
import type { PhotoLibraryDevelopOriginalPortCurrentV1 } from '../../photo-library-develop-original-current-v1.ts';
import { photoDevelopRawDevelopmentCopy } from '../../../i18n/lightscaper-raw-development-copy.ts';
import { photoDevelopSoftProofCopy } from '../../../i18n/lightscaper-develop-soft-proof-copy.ts';
import { photoDevelopPreviewRendererCopy } from '../../../i18n/lightscaper-develop-preview-renderer-copy.ts';
import { usePhotoDevelopPreviewRendererCurrentV1 } from './use-photo-develop-preview-renderer-current-v1.ts';
import type { ImageOutputSoftProofCurrentV1 } from '../../imaging/image-output-soft-proof-current-v1.ts';
import type { ExecutePhotoDevelopCurrentV1, PhotoLibraryDevelopWorkflowCurrentV1 } from '../../controller/shared/photo-library-develop-workflow-current-v1.ts';
import type { PhotoLibraryDevelopWorkflowV2 } from '../../controller/shared/photo-library-develop-workflow-v2.ts';
import type { ComponentType } from 'react';
import PhotoDevelopInputQualityMenuCurrentV1 from './PhotoDevelopInputQualityMenuCurrentV1.tsx';
import { usePhotoDevelopOfflineInputCurrentV1 } from './use-photo-develop-offline-input-current-v1.ts';
import type { PhotoDevelopInputQualityCurrentV1 } from '../../photo-develop-input-quality-current-v1.ts';
import './photo-develop.css';
type DevelopHook = (profile: 'legacy2' | 'current3', options: { generation: unknown; execute: ExecutePhotoDevelopV2 | ExecutePhotoDevelopCurrentV1 }) => PhotoDevelopHookLegacyV2 | PhotoDevelopHookCurrentV1;
const useDevelopForProfile = usePhotoDevelopForProfileV1 as DevelopHook;


const PhotoDevelopBrushMaskDialogV1 = lazy(() => import('./PhotoDevelopBrushMaskDialogV1.tsx'));
const PhotoDevelopMaskManagerV1 = lazy(() => import('./PhotoDevelopMaskManagerV1.tsx'));
const PhotoDevelopRepairSpotsDialogV1 = lazy(() => import('./PhotoDevelopRepairSpotsDialogV1.tsx'));
const PhotoDevelopRepairSpotsDialogCurrentV1 = lazy(() => import('./PhotoDevelopRepairSpotsDialogCurrentV1.tsx'));
const PhotoDevelopRawDevelopmentDialogCurrentV1 = lazy(() => import('./PhotoDevelopRawDevelopmentDialogCurrentV1.tsx'));
const PhotoDevelopSoftProofDialogCurrentV1 = lazy(() => import('./PhotoDevelopSoftProofDialogCurrentV1.tsx'));
const PhotoDevelopPreviewRendererDialogCurrentV1 = lazy(() => import('./PhotoDevelopPreviewRendererDialogCurrentV1.tsx'));

type Props = Omit<PhotoDevelopWorkspacePropsV2, 'execute' | 'loadProxy'> & {
	readonly executeLegacyDevelop?: ExecutePhotoDevelopV2;
	readonly legacySettings?: ReturnType<typeof usePhotoDevelopSettingsV2>;
	readonly settingsCurrent?: ReturnType<typeof usePhotoDevelopSettingsCurrentV1>;
	readonly withDerivedFrame?: PhotoLibraryDevelopOriginalPortCurrentV1['withDerivedFrame'];
} & (Readonly<{ profile: 'legacy2'; execute: ExecutePhotoDevelopV2; loadProxy: PhotoDevelopPreviewPropsV2['loadProxy'] }>
	| Readonly<{ profile: 'current3'; execute: ExecutePhotoDevelopCurrentV1; loadProxy: PhotoDevelopPreviewPropsCurrentV1['loadProxy'] }>);
export default function PhotoDevelopWorkspaceKernelV1(props: Props) {
	if (props.profile !== 'legacy2' && props.profile !== 'current3') throw new TypeError('Unknown Develop Workspace profile.');
	const profile = props.profile, legacySettings = profile === 'current3' ? props.legacySettings : props.settings;
	const RepairSpotsDialog = profile === 'current3' ? PhotoDevelopRepairSpotsDialogCurrentV1 : PhotoDevelopRepairSpotsDialogV1;
	const currentSettings = profile === 'current3' ? props.settingsCurrent : undefined, settings = currentSettings ?? legacySettings;
	const currentSettingsOwner = currentSettings?.owner, legacySettingsOwner = legacySettings?.owner;
	const { beforeOpen, photoId, readPreview, loadProxy, withOriginalFrame, withDerivedFrame, importCubeLut: importMethod, registerRetirement, registerDemandRetirement } = props;
	const selectedGeneration = props.generation, settingsOwner = settings?.owner, settingsDrain = settings?.drain;
	const [lifecycle, setLifecycle] = useState(0);
	const generation = useMemo(() => ({ selectedGeneration, lifecycle, readPreview, loadProxy, withOriginalFrame, withDerivedFrame, importMethod, registerRetirement, registerDemandRetirement, settingsOwner }),
		[selectedGeneration, lifecycle, readPreview, loadProxy, withOriginalFrame, withDerivedFrame, importMethod, registerRetirement, registerDemandRetirement, settingsOwner]);
	const execution = useRef({ method: props.execute, invoke: pin(props.execute, props) });
	if (execution.current.method !== props.execute) execution.current = { method: props.execute, invoke: pin(props.execute, props) };
	const execute = execution.current.invoke;
	const executeLegacyDevelop = useCapturedMethod(props.executeLegacyDevelop, props);
	const { owner, drain, snapshot } = useDevelopForProfile(profile, { generation, execute }), messages = photoDevelopCopy(props.locale);
	const [quality, setQuality] = useState(() => ({ owner, photoId: props.photoId, value: 'original' as PhotoDevelopInputQualityCurrentV1, revision: null as number | null }));
	const previewRenderer = usePhotoDevelopPreviewRendererCurrentV1(owner, props.photoId);
	const [snapshotName, setSnapshotName] = useState(''), [copyName, setCopyName] = useState('');
	const [rename, setRename] = useState<Readonly<{ owner: typeof owner; versionId: string; name: string; value: string }> | null>(null);
	const [deleteCopy, setDeleteCopy] = useState<Readonly<{ owner: typeof owner; document: NonNullable<typeof snapshot.document>; name: string }> | null>(null);
	const [snapshotAcknowledgement, setSnapshotAcknowledgement] = useState<Readonly<{ receipt: NonNullable<typeof snapshot.receipt>; message: string }> | null>(null);
	const [stoppedAutoSync, setStoppedAutoSync] = useState<typeof owner | null>(null);
	const versionChooser = useRef<HTMLSelectElement | null>(null), restoreVersionFocus = useRef<typeof owner | null>(null);
	const predecessor = useRef<Promise<void>>(Promise.resolve());
	const [entryFailure, setEntryFailure] = useState(() => ({ owner, failed: false }));
	const [resolution, setResolution] = useState(() => ({ owner, photoId: props.photoId, value: 'proxy' as PhotoDevelopResolutionV1 }));
	const selectedResolution = resolution.owner === owner && resolution.photoId === props.photoId ? resolution : { owner, photoId: props.photoId, value: 'proxy' as const };
	const [proof, setProof] = useState<Readonly<{ owner: typeof owner; photoId: string; value: Readonly<ImageOutputSoftProofCurrentV1> }> | null>(null);
	const changeInputQuality = (value: PhotoDevelopInputQualityCurrentV1) => { setQuality({ owner, photoId: props.photoId, value, revision: snapshot.document?.revision ?? null }); if (value === 'preview-derivative') setResolution({ owner, photoId: props.photoId, value: 'proxy' }); };
	const softProof = proof?.owner === owner && proof.photoId === props.photoId ? proof.value : undefined;
	const renderedResolution = useRef(selectedResolution); renderedResolution.current = selectedResolution;
	const live = useRef(true);
	const owned = useRef(owner); owned.current = owner;
	const rendered = useRef(snapshot); rendered.current = snapshot;
	const capabilityRef = useRef({ owner, readPreview, loadProxy, withOriginalFrame, withDerivedFrame, importMethod, registerRetirement, registerDemandRetirement, receiver: props });
	const previous = capabilityRef.current;
	if (previous.owner !== owner || previous.readPreview !== readPreview || previous.loadProxy !== loadProxy || previous.withOriginalFrame !== withOriginalFrame || previous.withDerivedFrame !== withDerivedFrame
		|| previous.importMethod !== importMethod || previous.registerRetirement !== registerRetirement || previous.registerDemandRetirement !== registerDemandRetirement) {
		capabilityRef.current = { owner, readPreview, loadProxy, withOriginalFrame, withDerivedFrame, importMethod, registerRetirement, registerDemandRetirement, receiver: props };
	}
	const capability = capabilityRef.current;
	const presentation = useMemo(() => ({ owner, capability, photoId }), [owner, capability, photoId]);
	const presented = useRef(presentation); presented.current = presentation;
	const tasks = useMemo(() => ({ owner, imports: new Set<() => Promise<void>>(), previews: new Set<() => Promise<void>>(),
		joined: Promise.resolve(), closing: null as Promise<void> | null, importing: false }), [owner]);
	const [importState, setImportState] = useState(() => ({ tasks, pending: false }));
	const registerImportRetirement = useCallback((retire: () => Promise<void>) => {
		tasks.imports.add(retire); return () => { tasks.joined = joinPhotoLibraryRetirementV1([tasks.joined, ...collect([retire])]);
			tasks.imports.delete(retire); void tasks.joined.catch(() => undefined); };
	}, [tasks]);
	const registerPreviewRetirement = useCallback((retire: () => Promise<void>) => {
		tasks.previews.add(retire); const unregister = Reflect.apply(capability.registerRetirement, capability.receiver, [retire]) as () => void;
		return () => { tasks.joined = joinPhotoLibraryRetirementV1([tasks.joined, ...collect([retire])]); tasks.previews.delete(retire);
			void tasks.joined.catch(() => undefined); unregister(); };
	}, [tasks, capability]);
	const onImportPending = useCallback((pending: boolean) => { if (owned.current === owner && live.current) setImportState({ tasks, pending }); }, [owner, tasks]);
	const previewSource = useMemo(() => ({ readPreview: pin(capability.readPreview, capability.receiver), loadProxy: pin(capability.loadProxy, capability.receiver),
		withOriginalFrame: capability.withOriginalFrame === undefined ? undefined : pin(capability.withOriginalFrame, capability.receiver),
		withDerivedFrame: capability.withDerivedFrame === undefined ? undefined : pin(capability.withDerivedFrame, capability.receiver) }), [capability]);
	const importCubeLut = useMemo(() => capability.importMethod ? ((file: Blob, options?: { signal?: AbortSignal }) => {
		if (!live.current || owned.current !== owner || tasks.importing || tasks.closing) return Promise.reject(new Error('A photo LUT import is unavailable or already pending.'));
		tasks.importing = true;
		return Promise.resolve().then(() => {
			if (options?.signal) Reflect.apply(AbortSignal.prototype.throwIfAborted, options.signal, []);
			if (!live.current || owned.current !== owner || tasks.closing) throw new Error('The photo LUT import presentation is retired.');
			return Reflect.apply(capability.importMethod!, capability.receiver, [file, options]) as ReturnType<PhotoLibraryCubeLutPortV1['importFile']>;
		})
			.finally(() => { tasks.importing = false; });
	}) : undefined, [owner, tasks, capability]);
	const retire = useCallback(() => {
		if (tasks.closing) return tasks.closing;
		let resolve!: () => void, reject!: (error: unknown) => void;
		const closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); tasks.closing = closing; void closing.catch(() => undefined);
		live.current = false;
		void joinPhotoLibraryRetirementV1([tasks.joined, ...collect(tasks.imports), ...collect(tasks.previews), owner.close(), settingsOwner?.dismiss() ?? null]).then(resolve, reject);
		return closing;
	}, [tasks, owner, settingsOwner]);
	useEffect(() => {
		if (!capability.registerDemandRetirement) return; return Reflect.apply(capability.registerDemandRetirement, capability.receiver, [retire]) as () => void;
	}, [capability, retire]);
	useEffect(() => {
		let current = true; live.current = true; setEntryFailure({ owner, failed: false });
		const closing = tasks.closing;
		void joinPhotoLibraryRetirementV1([predecessor.current, closing, drain(), settingsDrain?.() ?? null, beforeOpen ?? null]).then(() => {
			if (!current) return;
			// Registration cleanup permanently retires this owner. An active
			// effect replay receives a fresh owner only after its whole join.
			if (closing) { setLifecycle(value => value + 1); return; }
			return owner.open(photoId);
		}).catch(() => { if (current) setEntryFailure({ owner, failed: true }); });
		return () => {
			current = false; live.current = false;
			let resolve!: () => void, reject!: (error: unknown) => void;
			const pending = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
			predecessor.current = joinPhotoLibraryRetirementV1([predecessor.current, pending]); void predecessor.current.catch(() => undefined);
			void joinPhotoLibraryRetirementV1([tasks.closing, tasks.joined, ...collect(tasks.imports), ...collect(tasks.previews)]).then(resolve, reject);
		};
	}, [owner, drain, settingsDrain, photoId, beforeOpen, tasks, retire]);
	const mounted = () => live.current && owned.current === owner && presented.current === presentation;
	const close = () => { if (!mounted()) return; void retire().catch(() => undefined); Reflect.apply(props.onClose, props, []); };
	const current = () => mounted() && rendered.current === snapshot;
	const importing = tasks.importing || (importState.tasks === tasks && importState.pending);
	const run = (action: () => Promise<unknown>) => { if (current() && parentAvailable() && !snapshot.busy && !settingsOwner?.snapshot().busy && !importing) void action(); };
	const document = snapshot.document, draft = snapshot.draft;
	const availability = usePhotoDevelopOfflineInputCurrentV1(profile === 'current3', props.execute, owner, props.photoId, document?.revision, registerImportRetirement);
	const manualQuality = quality.owner === owner && quality.photoId === props.photoId && quality.revision === document?.revision ? quality.value : 'original';
	const inputQuality = availability.quality === 'preview-derivative' ? availability.quality : manualQuality;
	const effectiveResolution = inputQuality === 'preview-derivative' ? 'proxy' : selectedResolution.value;
	const withSettingsWrite = (action: () => Promise<unknown>, isCurrent: () => boolean): Promise<unknown> => {
		const sourceCurrent = () => mounted() && parentAvailable() && !tasks.closing && owner.snapshot().document === document && owner.snapshot().draft === draft;
		if (profile !== 'current3' || !document || !draft || snapshot.dirty || tasks.importing || !sourceCurrent() || !isCurrent()) return Promise.resolve(null);
		tasks.importing = true; onImportPending(true);
		const stop = new AbortController();
		const work = Promise.resolve().then(async () => {
			await joinPhotoLibraryRetirementV1(collect(tasks.previews));
			Reflect.apply(AbortSignal.prototype.throwIfAborted, stop.signal, []);
			if (!sourceCurrent() || !isCurrent()) return null;
			return action();
		}).finally(async () => {
			try {
				// A cancelled preparation also resumes an unchanged clean Source.
				// A replaced owner or dirty draft never receives this reload.
				if (sourceCurrent() && !owner.snapshot().dirty) await owner.reload();
			} finally { tasks.importing = false; onImportPending(false); unregister(); }
		});
		const joined = work.then(() => undefined, (error: unknown) => {
			if (!stop.signal.aborted || !Object.is(stop.signal.reason, error)) throw error;
		});
		void joined.catch(() => undefined);
		const unregister = registerImportRetirement(() => { stop.abort(); return joined; });
		return work;
	};
	const [legacyProof, setLegacyProof] = useState<Readonly<{ owner: typeof owner; document: typeof document; draft: typeof draft }> | null>(null);
	const legacyToken = useRef(legacyProof); legacyToken.current = legacyProof;
	const invalidateLegacy = () => { legacyToken.current = null; setLegacyProof(null); };
	const legacyEligible = profile === 'legacy2' || legacyProof?.owner === owner && legacyProof.document === document && legacyProof.draft === draft && legacyToken.current === legacyProof;
	const legacyDraft = useMemo(() => !currentSettingsOwner && legacySettingsOwner && legacyEligible
		&& draft && (draft.processVersion === 1 || draft.processVersion === 2) ? normalizeImageDevelopStateV1OrV2(draft) : null,
		[currentSettingsOwner, legacySettingsOwner, legacyEligible, draft]);
	const authoringDraft = useMemo(() => draft ? prepareImageDevelopAuthoringCurrentV1(draft) : null, [draft]);
	const edit = (value: ImageDevelopStateThroughV4) => { if (profile === 'current3') (owner as PhotoLibraryDevelopWorkflowCurrentV1).edit(value); else (owner as PhotoLibraryDevelopWorkflowV2).edit(normalizeImageDevelopStateV1OrV2(value)); };
	const Preview = (profile === 'current3' ? PhotoDevelopPreviewCurrentV1 : PhotoDevelopPreviewV2) as ComponentType<PhotoDevelopPreviewPropsCurrentV1>;
	useEffect(() => {
		if (profile !== 'current3' || currentSettingsOwner || !executeLegacyDevelop || !legacySettingsOwner || !document || !draft || draft.processVersion >= 3) return;
		const capturedDocument = document, capturedDraft = draft, stop = new AbortController(); let active = true;
		void executeLegacyDevelop(async value => {
			const context = capturePhotoDevelopExecutionContextV2(value, value.signal), acquired = await context.acquire();
			Reflect.apply(AbortSignal.prototype.throwIfAborted, context.signal, []);
			const port = capturePhotoLibraryDevelopPortV2(acquired);
			const proof = await port.read({ schemaVersion: 2, photoId: capturedDocument.photoId, versionId: capturedDocument.versionId }, { signal: context.signal });
			if (active && context.isCurrent() && owned.current === owner && owner.snapshot().document === capturedDocument && owner.snapshot().draft === capturedDraft
				&& proof.catalogId === capturedDocument.catalogId && proof.photoId === capturedDocument.photoId && proof.versionId === capturedDocument.versionId && proof.revision === capturedDocument.revision) {
				const token = { owner, document: capturedDocument, draft: capturedDraft }; legacyToken.current = token; setLegacyProof(token);
			}
		}, stop.signal).catch(() => undefined);
		return () => { active = false; stop.abort(); legacyToken.current = null; };
	}, [profile, executeLegacyDevelop, currentSettingsOwner, legacySettingsOwner, owner, document, draft]);
	const busy = snapshot.busy || settings?.snapshot.busy === true || importing || availability.pending, disabled = busy || !document;
	const selectedVersion = document?.versions.find(version => version.id === document.versionId);
	const virtualCopy = selectedVersion?.kind === 'virtual-copy' ? selectedVersion : undefined;
	const renameValue = rename && rename.owner === owner && rename.versionId === virtualCopy?.id && rename.name === virtualCopy.name ? rename.value : virtualCopy?.name ?? '';
	const activeVersionName = document?.versionId !== document?.activeVersionId
		? document?.versions.find(version => version.id === document.activeVersionId)?.name : undefined;
	const pendingDeletion = deleteCopy?.owner === owner && deleteCopy.document === document ? deleteCopy : null;
	useEffect(() => {
		if (restoreVersionFocus.current === owner && versionChooser.current && !busy) {
			restoreVersionFocus.current = null; versionChooser.current.focus();
		}
	}, [owner, busy, document]);
	useEffect(() => { if (settings?.snapshot.autoSync) setStoppedAutoSync(null); }, [settings?.snapshot.autoSync]);
	type LocalKind = NonNullable<PhotoDevelopGradientDialogPropsV1['kind'] | PhotoDevelopRangeMaskDialogPropsV1['kind']> | 'brush' | 'masks' | 'repairs' | 'raw-development' | 'soft-proof' | 'preview-renderer';
	type LocalEntry = Readonly<{ kind: LocalKind; owner: typeof owner; document: NonNullable<typeof document>; draft: NonNullable<typeof draft> }>;
	const [localEntry, setLocalEntry] = useState<LocalEntry | null>(null);
	const activeLocal = useRef(localEntry); activeLocal.current = localEntry;
	const parentAvailable = () => { const entry = activeLocal.current;
		return !entry || entry.kind !== 'raw-development' && entry.kind !== 'soft-proof' && entry.kind !== 'preview-renderer' || entry.owner !== owner || entry.document !== document || entry.draft !== draft; };
	const [brushPort, setBrushPort] = useState<Readonly<{ entry: LocalEntry; port: Readonly<PhotoLibraryDevelopMaskRasterPortV1> }> | null>(null);
	const [repairPort, setRepairPort] = useState<Readonly<{ entry: LocalEntry; port: Readonly<PhotoLibraryDevelopOriginalCapabilityCurrentV1> }> | null>(null);
	const [brushFailed, setBrushFailed] = useState<LocalEntry | null>(null);
	const [overlay, setOverlay] = useState<Readonly<{ entry: LocalEntry; recipe: string; selection: Readonly<ImageDevelopMaskOverlaySelectionV1>; mode: PhotoDevelopMaskDisplayModeV1 }> | null>(null);
	const localCurrent = () => current() && !busy && localEntry !== null && activeLocal.current === localEntry
		&& localEntry.owner === owner && localEntry.document === document && localEntry.draft === draft
		&& owner.snapshot().document === document && owner.snapshot().draft === draft;
	const brushCurrent = (localEntry?.kind === 'brush' || localEntry?.kind === 'repairs' || localEntry?.kind === 'raw-development' || localEntry?.kind === 'preview-renderer') && localEntry.owner === owner && localEntry.document === document && localEntry.draft === draft;
	const openLocal = (kind: LocalKind) => { if (current() && parentAvailable() && !busy && document && draft) {
		const entry = { kind, owner, document, draft }; activeLocal.current = entry; setLocalEntry(entry);
	} };
	const applyLocal: PhotoDevelopRangeMaskDialogPropsV1['onApply'] = (value, selection) => {
		if (!localCurrent() || !localEntry || !document) return;
		const captured = selection === null ? null : preparePhotoDevelopMaskDisplaySelectionV1(selection);
		if (!localCurrent()) return; invalidateLegacy(); edit(retainImageDevelopRawDevelopmentCurrentV1(draft, value));
		activeLocal.current = null;
		const next = owner.snapshot().draft;
		if (next && captured) setOverlay({ entry: { kind: localEntry.kind, owner, document, draft: next }, recipe: JSON.stringify(next),
			selection: Object.freeze({ maskId: captured.maskId, effectId: captured.effectId }), mode: captured.displayMode }); else setOverlay(null);
		setLocalEntry(null);
	};
	const closeLocal = () => { if (mounted() && activeLocal.current === localEntry) { activeLocal.current = null; setLocalEntry(null); } };
	useEffect(() => {
		if (localEntry?.kind !== 'brush' && localEntry?.kind !== 'repairs' && localEntry?.kind !== 'raw-development') return;
		const entry = localEntry, stop = new AbortController(); let liveEntry = true;
		const entryCurrent = () => liveEntry && live.current && owned.current === entry.owner && activeLocal.current === entry
			&& entry.owner.snapshot().document === entry.document && entry.owner.snapshot().draft === entry.draft;
		const work = joinPhotoLibraryRetirementV1(collect(tasks.previews)).then(async () => {
			Reflect.apply(AbortSignal.prototype.throwIfAborted, stop.signal, []);
			if (!entryCurrent()) return;
			const publish = async (context: Readonly<{ signal: AbortSignal; isCurrent: () => boolean }>, acquire: () => Promise<Readonly<PhotoLibraryDevelopPortV2 | PhotoLibraryDevelopPortCurrentV1>>) => {
				Reflect.apply(AbortSignal.prototype.throwIfAborted, context.signal, []);
				if (!entryCurrent() || !context.isCurrent()) return;
				const port = await acquire();
				Reflect.apply(AbortSignal.prototype.throwIfAborted, context.signal, []);
				if (entry.kind === 'repairs' || entry.kind === 'raw-development') {
					if (!port.original) throw new Error('Selected Original authoring is unavailable.');
					const original: Readonly<PhotoLibraryDevelopOriginalCapabilityCurrentV1> = port.original;
					const mode = entry.draft.processVersion === 4 ? entry.draft.rawDevelopment.mode : 'canonical';
					const input: Readonly<PhotoLibraryDevelopOriginalPortV1> = mode === 'canonical' ? Object.freeze({ withFrame: pin(original.withFrame, original) }) : Object.freeze({
						withFrame: <Result,>(request: Parameters<PhotoLibraryDevelopOriginalPortV1['withFrame']>[0], consume: (view: Parameters<Parameters<PhotoLibraryDevelopOriginalPortV1['withFrame']>[1]>[0]) => Result | Promise<Result>, options?: Readonly<{ signal?: AbortSignal }>) => {
							if (!original.withDerivedFrame) return Promise.reject(new Error('Derived RAW repair input is unavailable.'));
							return original.withDerivedFrame({ ...request, profile: mode === 'headroom' ? 'linear-headroom-v1' : 'highlight-recovery-v1' },
								view => consume(Object.freeze({ photoId: view.photoId, revision: view.revision, frame: view.frame })), options);
						} });
					if (entryCurrent() && context.isCurrent()) setRepairPort({ entry, port: entry.kind === 'raw-development' ? original : input });
				} else {
					if (!port.maskRasters) throw new Error('Selected brush installation is unavailable.');
					if (entryCurrent() && context.isCurrent()) setBrushPort({ entry, port: port.maskRasters });
				}
			};
			if (profile === 'current3') await (execute as ExecutePhotoDevelopCurrentV1)(async value => {
				const context = capturePhotoDevelopExecutionContextCurrentV1(value, value.signal);
				await publish(context, async () => capturePhotoLibraryDevelopPortCurrentV1(await context.acquire(), context.signal));
			}, stop.signal);
			else await (execute as ExecutePhotoDevelopV2)(async value => {
				const context = capturePhotoDevelopExecutionContextV2(value, value.signal);
				await publish(context, async () => capturePhotoLibraryDevelopPortV2(await context.acquire()));
			}, stop.signal);
		});
		const joined = work.then(() => undefined, () => { if (liveEntry && activeLocal.current === entry) setBrushFailed(entry); });
		const unregister = registerImportRetirement(() => { stop.abort(); return joined; });
		return () => { liveEntry = false; stop.abort(); unregister(); };
	}, [profile, localEntry, execute, registerImportRetirement, tasks]);
	const recipe = useMemo(() => draft ? JSON.stringify(draft) : null, [draft]);
	const selectedOverlay = overlay?.entry.owner === owner && overlay.entry.document.photoId === document?.photoId
		&& overlay.entry.document.versionId === document?.versionId && overlay.recipe === recipe ? overlay : undefined;
	useEffect(() => { if (overlay && !selectedOverlay) setOverlay(null); }, [overlay, selectedOverlay]);
	const catalogId = document?.catalogId ?? props.catalogId;
	const now = () => new Date().toISOString();
	const applySnapshot = (command: Extract<PhotoLibraryDevelopCommandV2, { type: 'save-develop-snapshot' | 'restore-develop-snapshot' | 'delete-develop-snapshot' }>, message: string) => {
		run(async () => { const receipt = await owner.apply(command); if (receipt && mounted()) setSnapshotAcknowledgement({ receipt, message }); });
	};
	return <AudioEditorDialogShell title={`${messages.title}: ${props.label}`} onClose={close} className="lightscaper-dialog lightscaper-develop-dialog"
		overlayClassName="lightscaper-dialog-backdrop" closeOnOutside={false}>
		<div data-photo-develop-workspace><p>{messages.description}</p>
			{entryFailure.owner === owner && entryFailure.failed && <p role="alert">{messages.previewFailed}</p>}
			{busy && <p role="status">{messages.working}</p>}{(snapshot.error || availability.failed) && <p role="alert">{snapshot.error ?? messages.previewFailed}</p>}
			{snapshot.dirty && <p role="status">{messages.dirty}</p>}
			{snapshot.receipt && (!snapshot.dirty || snapshot.receipt.notices.length > 0 || snapshot.notice) && <div role="status" data-photo-develop-ack>
				{!snapshot.dirty && <p>{snapshotAcknowledgement?.receipt === snapshot.receipt ? snapshotAcknowledgement.message : messages.acknowledged}</p>}
				{snapshot.receipt.notices.includes('cleanup-failed') && <p>{messages.cleanupFailed}</p>}
				{snapshot.notice === 'refresh-failed' && <p>{messages.refreshFailed}</p>}</div>}
			{document && draft && <>
				{stoppedAutoSync === owner && !settings?.snapshot.autoSync && <p role="status">{photoDevelopSettingsCopy(props.locale, profile).autoVersionChanged}</p>}
				{currentSettings && catalogId && <PhotoDevelopSettingsMenuCurrentV1 locale={props.locale} owner={currentSettings.owner} snapshot={currentSettings.snapshot}
					source={{ schemaVersion: 3, catalogId, photoId: document.photoId, versionId: document.versionId, revision: document.revision, develop: draft }}
					selectedIds={props.selectedIds ?? [document.photoId]} disabled={busy} dirty={snapshot.dirty} quickActiveVersionName={activeVersionName}
						isCurrent={() => mounted() && parentAvailable() && owner.snapshot().document === document && owner.snapshot().draft === draft} onChanged={() => owner.reload()} withWritePreviewRetirement={withSettingsWrite}
					resolution={{ value: effectiveResolution, fullAvailable: props.withOriginalFrame !== undefined && inputQuality === 'original' && !availability.pending && !availability.failed,
						onChange: value => { if (current() && parentAvailable() && renderedResolution.current === selectedResolution) setResolution({ owner, photoId: props.photoId, value }); } }}
					localAdjustments={{ onOpen: openLocal }} repairs={{ available: props.withOriginalFrame !== undefined, onOpen: () => { openLocal('repairs'); } }} rawDevelopment={{ onOpen: () => { openLocal('raw-development'); } }} softProof={{ onOpen: () => { if (!activeLocal.current) openLocal('soft-proof'); } }}
					inputQuality={{ value: inputQuality, onChange: changeInputQuality }} previewRenderer={{ onOpen: () => { if (!activeLocal.current) openLocal('preview-renderer'); } }} />}
				{!currentSettings && legacySettings && legacyEligible && legacyDraft && catalogId && <PhotoDevelopSettingsMenuV2 locale={props.locale} owner={legacySettings.owner} snapshot={legacySettings.snapshot}
					source={{ schemaVersion: 2, catalogId, photoId: document.photoId, versionId: document.versionId, revision: document.revision, develop: legacyDraft }}
					selectedIds={props.selectedIds ?? [document.photoId]} disabled={busy} dirty={snapshot.dirty} quickActiveVersionName={activeVersionName}
					isCurrent={() => mounted() && parentAvailable() && owner.snapshot().document === document && (profile === 'legacy2'
						|| legacyToken.current === legacyProof && owner.snapshot().draft === draft && draft.processVersion < 3)} onChanged={() => owner.reload()}
					resolution={{ value: effectiveResolution, fullAvailable: props.withOriginalFrame !== undefined && inputQuality === 'original' && !availability.pending && !availability.failed,
						onChange: value => { if (current() && parentAvailable() && renderedResolution.current === selectedResolution) setResolution({ owner, photoId: props.photoId, value }); } }}
					localAdjustments={{ onOpen: openLocal }} repairs={profile === 'current3' ? { available: props.withOriginalFrame !== undefined, onOpen: () => { openLocal('repairs'); } } : undefined} />}
				{(!settings || !currentSettings && !legacyEligible) && <details className="lightscaper-develop-settings-menu"><EditorDisclosureTrigger>{photoDevelopSettingsCopy(props.locale, profile).menu}</EditorDisclosureTrigger>
					{profile === 'current3' && <PhotoDevelopInputQualityMenuCurrentV1 locale={props.locale} disabled={busy} isCurrent={() => current() && !activeLocal.current} value={inputQuality} onChange={changeInputQuality} />}
					{profile === 'current3' && <EditorButton type="button" disabled={busy} onClick={() => { if (current() && !activeLocal.current) openLocal('preview-renderer'); }}>{photoDevelopPreviewRendererCopy(props.locale).menu}</EditorButton>}
					{profile === 'current3' && <EditorButton type="button" disabled={busy} onClick={() => { if (current() && !activeLocal.current) openLocal('soft-proof'); }}>{photoDevelopSoftProofCopy(props.locale).menu}</EditorButton>}
					{profile === 'current3' && <EditorButton type="button" disabled={busy} onClick={() => { if (current()) openLocal('raw-development'); }}>{photoDevelopRawDevelopmentCopy(props.locale).menu}</EditorButton>}
					<PhotoDevelopLocalAdjustmentsMenuV1 locale={props.locale} disabled={busy} isCurrent={current} localAdjustments={{ onOpen: openLocal }}
						resolution={{ value: effectiveResolution, fullAvailable: props.withOriginalFrame !== undefined && inputQuality === 'original' && !availability.pending && !availability.failed,
							onChange: value => { if (current() && parentAvailable() && renderedResolution.current === selectedResolution) setResolution({ owner, photoId: props.photoId, value }); } }}
						repairs={profile === 'current3' ? { available: props.withOriginalFrame !== undefined, onOpen: () => { openLocal('repairs'); } } : undefined} /></details>}
				<label>{messages.version}<EditorSelect ref={versionChooser} value={document.versionId} disabled={busy || snapshot.dirty} onChange={event => {
					const id = event.currentTarget.value;
					if (id === document.versionId || !document.versions.some(version => version.id === id)) return;
					run(() => {
						if (settingsOwner?.snapshot().autoSync) { settingsOwner.clearAutoSync(); setStoppedAutoSync(owner); }
						setRename(null); return owner.open(props.photoId, id);
					});
				}}>{document.versions.map(version => <option key={version.id} value={version.id}>{version.name}</option>)}</EditorSelect></label>
				<EditorButton type="button" disabled={busy || snapshot.dirty || document.activeVersionId === document.versionId}
					onClick={() => { run(() => owner.apply({ type: 'activate-version', versionId: document.versionId })); }}>{messages.useVersion}</EditorButton>
				<div className="lightscaper-develop-layout"><Preview {...props} {...previewSource} registerRetirement={registerPreviewRetirement} develop={draft} messages={messages} revision={document.revision} resolution={effectiveResolution}
					inputQuality={profile === 'current3' ? inputQuality : undefined} softProof={profile === 'current3' ? softProof : undefined} previewRenderer={profile === 'current3' && previewRenderer.value === 'gpu-preferred' ? previewRenderer.value : undefined}
					maskOverlay={selectedOverlay?.selection} maskOverlayMode={selectedOverlay?.mode} suspended={brushCurrent || profile === 'current3' && importing || availability.pending || availability.failed} isCurrent={() => mounted() && owner.snapshot().document === document && owner.snapshot().draft === draft} />
					<PhotoDevelopEffectsV2 effects={draft.effects} owner={owner} messages={messages} disabled={busy}
						isCurrent={() => mounted() && parentAvailable() && owner.snapshot().document === document} importCubeLut={importCubeLut}
						onImportPending={onImportPending} registerImportRetirement={registerImportRetirement} /></div>
				<div className="lightscaper-develop-history"><section aria-label={messages.history}><h3>{messages.history}</h3>
					<label>{messages.history}<EditorSelect value={document.history.cursor} disabled={busy || snapshot.dirty} onChange={event => {
						const cursor = Number(event.currentTarget.value); run(() => owner.apply({ type: 'select-develop-history', versionId: document.versionId, cursor }));
					}}>{document.history.entries.map(entry => <option key={entry.index} value={entry.index}>{entry.label}</option>)}</EditorSelect></label>
				</section><section aria-label={messages.snapshots}><h3>{messages.snapshots}</h3>
					<label>{messages.snapshotName}<EditorInput value={snapshotName} maxLength={256} disabled={busy} onChange={event => { if (mounted()) setSnapshotName(event.currentTarget.value); }} /></label>
					<EditorButton type="button" disabled={busy || snapshot.dirty || !snapshotName.trim()} onClick={() => {
						const name = snapshotName.trim(); applySnapshot({ type: 'save-develop-snapshot', versionId: document.versionId,
							id: crypto.randomUUID(), name, createdAt: now() }, `${messages.snapshotSaved}: ${name}`);
					}}>{messages.saveSnapshot}</EditorButton>
					<ul>{document.snapshots.map(saved => <li key={saved.id}>{saved.name}
						<EditorButton type="button" disabled={busy || snapshot.dirty} aria-label={`${messages.restoreSnapshot}: ${saved.name}`} onClick={() => {
							applySnapshot({ type: 'restore-develop-snapshot', versionId: document.versionId, snapshotId: saved.id, label: messages.restoreLabel, createdAt: now() }, `${messages.snapshotRestored}: ${saved.name}`);
						}}>{messages.restoreSnapshot}</EditorButton>
						<EditorButton type="button" disabled={busy || snapshot.dirty} aria-label={`${messages.deleteSnapshot}: ${saved.name}`} onClick={() => {
							applySnapshot({ type: 'delete-develop-snapshot', versionId: document.versionId, snapshotId: saved.id }, `${messages.snapshotDeleted}: ${saved.name}`);
						}}>{messages.deleteSnapshot}</EditorButton></li>)}</ul>
				</section><section><label>{messages.copyName}<EditorInput value={copyName} maxLength={256} disabled={busy} onChange={event => { if (mounted()) setCopyName(event.currentTarget.value); }} /></label>
					<p>{messages.createActiveCopy}</p><EditorButton type="button" disabled={busy || snapshot.dirty || !copyName.trim()} onClick={() => { run(() => owner.apply({ type: 'create-virtual-copy', sourceVersionId: document.versionId,
						id: crypto.randomUUID(), name: copyName.trim(), createdAt: now() })); }}>{messages.createCopy}</EditorButton>
					{virtualCopy && <label>{messages.renameCopyName}<EditorInput value={renameValue} maxLength={256} disabled={busy} onChange={event => {
						if (mounted()) setRename({ owner, versionId: virtualCopy.id, name: virtualCopy.name, value: event.currentTarget.value });
					}} /></label>}
					<EditorButton type="button" disabled={busy || snapshot.dirty || !virtualCopy || !renameValue.trim() || renameValue.trim() === virtualCopy.name}
						onClick={() => { run(() => owner.apply({ type: 'rename-virtual-copy', versionId: document.versionId, name: renameValue.trim() })); }}>{messages.renameCopy}</EditorButton>
					<EditorButton type="button" disabled={busy || snapshot.dirty || !virtualCopy}
						onClick={() => { if (current() && !busy && !snapshot.dirty && virtualCopy) setDeleteCopy({ owner, document, name: virtualCopy.name }); }}>{messages.deleteCopy}</EditorButton>
				</section></div>
			</>}
			{pendingDeletion && <AudioEditorDialogShell title={`${messages.deleteCopy}: ${pendingDeletion.name}`} role="alertdialog"
				className="lightscaper-dialog" overlayClassName="lightscaper-dialog-backdrop" closeOnOutside={false}
				initialFocus="[data-develop-delete-copy-cancel]" onClose={() => { setDeleteCopy(null); }}>
				<p>{messages.deleteCopyDetails}</p><div className="lightscaper-develop-actions">
					<EditorButton type="button" data-develop-delete-copy-cancel onClick={() => { setDeleteCopy(null); }}>{messages.cancel}</EditorButton>
					<EditorButton type="button" disabled={busy || snapshot.dirty} onClick={() => { run(async () => {
						setDeleteCopy(null);
						restoreVersionFocus.current = owner;
						await owner.apply({ type: 'delete-virtual-copy', versionId: pendingDeletion.document.versionId });
					}); }}>{messages.deleteCopy}</EditorButton>
				</div>
			</AudioEditorDialogShell>}
			{localEntry && document && draft && authoringDraft && localEntry.owner === owner && localEntry.document === document && localEntry.draft === draft
				&& (localEntry.kind === 'preview-renderer'
					? <Suspense fallback={<p role="status">{messages.working}</p>}><PhotoDevelopPreviewRendererDialogCurrentV1 value={previewRenderer.value} locale={props.locale} disabled={busy}
						isCurrent={localCurrent} onApply={value => { if (!localCurrent()) return;
							previewRenderer.apply(value); activeLocal.current = null; setLocalEntry(null);
						}} onClose={closeLocal} /></Suspense>
					: localEntry.kind === 'soft-proof'
					? <Suspense fallback={<p role="status">{messages.working}</p>}><PhotoDevelopSoftProofDialogCurrentV1 value={softProof} locale={props.locale} disabled={busy}
						isCurrent={localCurrent} onApply={value => { if (!localCurrent()) return;
							setProof(value ? { owner, photoId: props.photoId, value } : null); activeLocal.current = null; setLocalEntry(null);
						}} onClose={closeLocal} /></Suspense>
					: localEntry.kind === 'raw-development'
					? repairPort?.entry === localEntry
						? <Suspense fallback={<p role="status">{messages.working}</p>}><PhotoDevelopRawDevelopmentDialogCurrentV1 photoId={document.photoId} revision={document.revision}
							develop={draft} original={repairPort.port} locale={props.locale} disabled={busy} isCurrent={localCurrent} onApply={value => {
								if (!localCurrent()) return; invalidateLegacy(); edit(value); activeLocal.current = null; setLocalEntry(null); setOverlay(null);
							}} onClose={closeLocal} registerRetirement={registerImportRetirement} /></Suspense>
						: <p role={brushFailed === localEntry ? 'alert' : 'status'}>{messages.working}</p>
					: localEntry.kind === 'repairs'
					? repairPort?.entry === localEntry
						? <Suspense fallback={<p role="status">{messages.working}</p>}><RepairSpotsDialog photoId={document.photoId} revision={document.revision}
							develop={authoringDraft} original={repairPort.port} locale={props.locale} disabled={busy} isCurrent={localCurrent} onApply={value => { applyLocal(value, null); }}
							onClose={closeLocal} registerRetirement={registerImportRetirement} /></Suspense>
						: <p role={brushFailed === localEntry ? 'alert' : 'status'}>{messages.working}</p>
					: localEntry.kind === 'brush'
					? brushPort?.entry === localEntry
						? <Suspense fallback={<p role="status">{photoDevelopBrushMaskCopy(props.locale).working}</p>}><PhotoDevelopBrushMaskDialogV1 port={brushPort.port}
							develop={authoringDraft} locale={props.locale} disabled={busy} isCurrent={localCurrent} onApply={applyLocal} onClose={closeLocal} registerRetirement={registerImportRetirement} /></Suspense>
						: <p role={brushFailed === localEntry ? 'alert' : 'status'}>{brushFailed === localEntry ? photoDevelopBrushMaskCopy(props.locale).failed : photoDevelopBrushMaskCopy(props.locale).working}</p>
					: localEntry.kind === 'masks'
					? <Suspense fallback={<p role="status">{messages.working}</p>}><PhotoDevelopMaskManagerV1 develop={authoringDraft} locale={props.locale} disabled={busy}
						isCurrent={localCurrent} onApply={applyLocal} onClose={closeLocal} /></Suspense>
					: localEntry.kind === 'luminance-range' || localEntry.kind === 'color-range'
					? <PhotoDevelopRangeMaskDialogV1 key={localEntry.kind} kind={localEntry.kind} develop={authoringDraft} locale={props.locale} disabled={busy} isCurrent={localCurrent}
						onApply={applyLocal} onClose={closeLocal} />
					: <PhotoDevelopGradientDialogV1 key={localEntry.kind} kind={localEntry.kind} develop={authoringDraft} locale={props.locale} disabled={busy} isCurrent={localCurrent}
						onApply={applyLocal} onClose={closeLocal} />)}
			<div className="lightscaper-develop-actions"><EditorButton type="button" disabled={disabled || !snapshot.dirty} onClick={() => { run(async () => {
				const syncLegacy = legacyEligible; invalidateLegacy(); const receipt = await owner.save(messages.editLabel);
				if (receipt && mounted() && catalogId) {
					if (currentSettingsOwner) await currentSettingsOwner.syncAcknowledged({ schemaVersion: 3, catalogId, photoId: receipt.snapshot.photoId,
						versionId: receipt.snapshot.versionId, revision: receipt.snapshot.revision, develop: receipt.snapshot.develop }, photoDevelopSettingsCopy(props.locale, profile).autoLabel);
					else if (syncLegacy && (receipt.snapshot.develop.processVersion === 1 || receipt.snapshot.develop.processVersion === 2)) await legacySettingsOwner?.syncAcknowledged({ schemaVersion: 2, catalogId,
						photoId: receipt.snapshot.photoId, versionId: receipt.snapshot.versionId, revision: receipt.snapshot.revision, develop: receipt.snapshot.develop }, photoDevelopSettingsCopy(props.locale).autoLabel);
				}
			}); }}>{messages.save}</EditorButton>
				<EditorButton type="button" disabled={disabled || !snapshot.dirty} onClick={() => { if (current() && parentAvailable()) owner.discard(); }}>{messages.discard}</EditorButton>
				<EditorButton type="button" disabled={busy || snapshot.dirty} onClick={() => { run(() => owner.open(props.photoId, document?.versionId)); }}>{messages.reload}</EditorButton>
				<EditorButton type="button" disabled={!busy} onClick={() => { if (current() && parentAvailable()) void joinPhotoLibraryRetirementV1([owner.cancel(), settingsOwner?.cancel() ?? null, ...collect(tasks.imports)]).catch(() => undefined); }}>{messages.cancel}</EditorButton>
				<EditorButton type="button" onClick={close}>{messages.close}</EditorButton></div>
		</div>
	</AudioEditorDialogShell>;
}

function pin<Method extends (...args: never[]) => unknown>(method: Method, receiver: unknown): Method {
	return ((...args: unknown[]): unknown => Reflect.apply(method, receiver, args) as unknown) as unknown as Method;
}

function collect(callbacks: Iterable<() => Promise<void>>): Promise<void>[] {
	return [...callbacks].map(callback => { try { return callback(); } catch (error) { return Promise.reject(error); } });
}
