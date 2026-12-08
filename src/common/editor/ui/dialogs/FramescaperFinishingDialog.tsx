import { parseFinishingNoiseProfile as parseNoiseProfile, noiseProfileFailure } from './dialog-input-validation.ts';
import { usePresentationFeedback, feedbackFailure, type PresentationFeedback } from '../presentation-feedback.ts';
/* SPDX-License-Identifier: AGPL-3.0-only */

import { FRAMESCAPER_FINISHING_ADDITIONAL_COPY } from '../../../i18n/editor-framescaper-finishing-additional-copy.ts';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createStableId } from '../../stable-id.js';

import { Button } from '@soundscaper/design-system/Button';
import { DialogFooter } from '@soundscaper/design-system/Footer';

import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import {
	CaptionInterchangeLosses,
	CaptionSidecarEditor,
	CubeLutControls,
	MotionAnalysisControls,
	record,
	records,
	targetToken,
	text,
} from './FramescaperFinishingPanels.tsx';
import { runAwaitedAudioEditorOperation } from '../workspace/audio-editor-workspace-runner.ts';
import {
	createFramescaperFinishingCommand,
	createFramescaperFinishingDialogModel,
	exportFramescaperCaptionSidecar,
	importFramescaperCaptionSidecar,
} from '../framescaper-finishing-dialog-model.ts';
import type { FramescaperFinishingSurface } from '../framescaper-finishing-menu.ts';
import type { VideoCaptionInterchangeFormatV1, VideoCaptionInterchangeLossV1 } from '../../video-caption-interchange-contract-v27.ts';
import {
	openFramescaperCaptionSidecarFile,
	saveFramescaperCaptionSidecarFile,
	type FramescaperCaptionFileService,
} from '../framescaper-caption-file-interchange.ts';
import {
	createFramescaperDialogueChainAddCommand,
	createFramescaperDialogueChain,
} from '../../../../framescaper/editor-audio-dialogue-chain-finishing.ts';
import {
	analysisRangeIssue,
	framescaperMotionAnalysisActionsFor,
	type FramescaperMotionAnalysisProgress,
} from '../../../../framescaper/editor-motion-analysis-actions-finishing.ts';
import { framescaperCubeLutActionsFor } from '../../../../framescaper/editor-cube-lut-actions-finishing.ts';
import { useCaptionTrackFields } from './useCaptionTrackFields.ts';
import { withFramescaperSidecarFile } from '../framescaper-sidecar-file.ts';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

interface FramescaperFinishingControllerPort {
	readonly actions: Readonly<{
		readonly edit: Readonly<{ commit(command: unknown): unknown }>;
	}>;
}

interface FramescaperFinishingDialogProps {
	readonly surface: FramescaperFinishingSurface;
	readonly controller: FramescaperFinishingControllerPort;
	readonly project: unknown;
	readonly selectedTrackId?: string | null;
	readonly fileService: FramescaperCaptionFileService;
	readonly editingBlocked: boolean;
	readonly readOnly: boolean;
	readonly copy?: Readonly<Record<string, string>>;
	readonly run: (operation: () => unknown) => unknown;
	readonly onClose: () => void;
}

export default function FramescaperFinishingDialog({
	surface, controller, project, selectedTrackId = null, editingBlocked, readOnly,
	copy = {}, fileService, run, onClose,
}: FramescaperFinishingDialogProps) {
	const model = useMemo(() => createFramescaperFinishingDialogModel({ surface, project, copy }), [
		project, surface, copy,
	]);
	const [documentDraft, setDocumentDraft] = useState<{ baseline: string; text: string } | null>(null);
	const [pending, setPending] = useState(false);
	const [status, setStatus] = usePresentationFeedback(copy, FRAMESCAPER_FINISHING_ADDITIONAL_COPY, 'framescaperFinishing');
	const [error, setError] = usePresentationFeedback(copy, FRAMESCAPER_FINISHING_ADDITIONAL_COPY, 'framescaperFinishing');
	const [captionFormat, setCaptionFormat] = useState<VideoCaptionInterchangeFormatV1>('srt');
	const { captionTrackId, setCaptionTrackId, captionSequenceId, setCaptionSequenceId,
		captionTrackName, setCaptionTrackName, captionLanguage, setCaptionLanguage } = useCaptionTrackFields(project);
	const [captionSidecar, setCaptionSidecar] = useState('');
	const [replaceCaptionTrack, setReplaceCaptionTrack] = useState(false);
	const [captionLosses, setCaptionLosses] = useState<readonly VideoCaptionInterchangeLossV1[]>([]);
	const [profiledNoiseReduction, setProfiledNoiseReduction] = useState(false);
	const [noiseProfileText, setNoiseProfileText] = useState('');
	const captionFileRef = useRef<HTMLInputElement | null>(null);
	const captionLifetimeRef = useRef(true);
	const finishingProjectId = record(project).id;
	const operationScope = `${editorProjectEditSessionKey(controller, finishingProjectId)}:${surface}`;
	const operationOwnerRef = useRef({ scope: operationScope, operation: null as object | null });
	if (operationOwnerRef.current.scope !== operationScope) {
		operationOwnerRef.current = { scope: operationScope, operation: null };
	}
	const cubeLutFileRef = useRef<HTMLInputElement | null>(null);
	const cubeLutAbortRef = useRef<AbortController | null>(null);
	const motionRuntime = framescaperMotionAnalysisActionsFor(controller);
	const cubeLutRuntime = framescaperCubeLutActionsFor(controller);
	const inventoryOwner = useMemo(() => ({ project, motionRuntime, cubeLutRuntime }), [project, motionRuntime, cubeLutRuntime]);
	const motionTargets = useMemo(() => surface === 'motion-tracking' ? inventoryOwner.motionRuntime?.targets() ?? [] : [], [surface, inventoryOwner]);
	const [motionStackId, setMotionStackId] = useState(() => motionTargets[0]?.stackId ?? '');
	const motionTarget = motionTargets.find(({ stackId }) => stackId === motionStackId)
		?? motionTargets[0] ?? null;
	const [motionStartFrame, setMotionStartFrame] = useState(() => motionTarget?.startFrame ?? 0);
	const [motionEndFrame, setMotionEndFrame] = useState(() => motionTarget?.endFrame ?? 0);
	const [motionProgress, setMotionProgress] = useState<FramescaperMotionAnalysisProgress | null>(null);
	const motionAbortRef = useRef<AbortController | null>(null);
	const cubeLutTargets = useMemo(() => surface === 'grading-presets' ? inventoryOwner.cubeLutRuntime?.targets() ?? [] : [], [surface, inventoryOwner]);
	const [cubeLutTargetToken, setCubeLutTargetToken] = useState(() => (
		cubeLutTargets[0] ? targetToken(cubeLutTargets[0]) : ''
	));
	const cubeLutTarget = cubeLutTargets.find((target) => targetToken(target) === cubeLutTargetToken)
		?? cubeLutTargets[0] ?? null;

	useEffect(() => {
		setPending(false);
		setStatus('');
		setError('');
		setCaptionFormat('srt');
		setCaptionSidecar('');
		setDocumentDraft(null);
		setReplaceCaptionTrack(false);
		setCaptionLosses([]);
	}, [operationScope, setError, setStatus]);
	useEffect(() => {
		setMotionStackId(motionTarget?.stackId ?? '');
		setMotionStartFrame(motionTarget?.startFrame ?? 0);
		setMotionEndFrame(motionTarget?.endFrame ?? 0);
	}, [motionTarget?.stackId, motionTarget?.sourceId, motionTarget?.startFrame, motionTarget?.endFrame]);
	useEffect(() => () => { motionAbortRef.current?.abort(); }, [finishingProjectId, surface]);
	useEffect(() => () => { cubeLutAbortRef.current?.abort(); }, [finishingProjectId, surface]);
	useEffect(() => {
		captionLifetimeRef.current = true;
		return () => { captionLifetimeRef.current = false; };
	}, []);

	const blocked = pending || editingBlocked || readOnly;
	const exportBlocked = pending || (editingBlocked && !readOnly);
	const editingCaptions = surface === 'captions';
	const displayedDocument = documentDraft?.text ?? model.documentText;
	const documentDirty = displayedDocument !== model.documentText;
	const captionDraftDirty = editingCaptions && documentDirty;
	const finishingDraftDirty = (surface === 'motion-tracking' || surface === 'grading-presets')
		&& documentDirty;
	const motionSource = motionTarget ? records(record(project).sources).find(({ id }) => id === motionTarget.sourceId)
		: undefined;
	const motionRangeIssue = motionTarget === null ? null
		: analysisRangeIssue(motionStartFrame, motionEndFrame, Number(motionSource?.sourceFrameCount));
	const claimOperation = (): (() => boolean) => {
		const owner = operationOwnerRef.current;
		const invocation = {};
		owner.operation = invocation;
		return () => captionLifetimeRef.current && operationOwnerRef.current === owner
			&& owner.operation === invocation;
	};
	const perform = (operation: (current: () => boolean) => unknown, success: PresentationFeedback | (() => PresentationFeedback), readOperation = false): void => {
		if (readOperation ? exportBlocked : blocked) return;
		const current = claimOperation();
		setPending(true);
		setStatus('');
		setError('');
		if (editingCaptions) setCaptionLosses([]);
		void runAwaitedAudioEditorOperation(run, () => operation(current))
			.then(() => { if (current()) setStatus(typeof success === 'function' ? success() : success); })
			.catch((operationError: unknown) => {
				if (current()) setError(feedbackFailure(operationError));
			})
			.finally(() => { if (current()) setPending(false); });
	};
	const applyDocument = (): void => {
		if (documentDirty && documentDraft?.baseline !== model.documentText) {
			setError({ key: editingCaptions ? 'captionDraftChanged' : 'finishingDraftChanged' });
			return;
		}
		perform(() => controller.actions.edit.commit(createFramescaperFinishingCommand(surface, project, displayedDocument)), () => {
			setDocumentDraft(null);
			return { key: 'framescaperFinishingApplied' };
		});
	};
	let captionImportSummary: PresentationFeedback = '';
	const commitSidecar = async (current: () => boolean, format: VideoCaptionInterchangeFormatV1, sidecar: string, prefix?: string): Promise<void> => {
		const imported = importFramescaperCaptionSidecar({
			project, format, text: sidecar,
			trackId: captionTrackId, sequenceId: captionSequenceId,
			trackName: captionTrackName, language: captionLanguage,
		});
		const id = imported.result.track.id;
		if (imported.command !== null && captionTracks(project).some(track => track.id === id)
			&& (!replaceCaptionTrack || id !== captionTrackId)) {
			captionImportSummary = { key: 'captionReplacementRequired', prefix };
			return;
		}
		if (imported.command !== null) await controller.actions.edit.commit(imported.command);
		if (!current()) return;
		setCaptionTrackId(id);
		setReplaceCaptionTrack(false);
		setCaptionLosses(imported.result.losses);
		captionImportSummary = { ...lossSummary(imported.result.losses.length), prefix };
	};
	const importSidecar = (): void => {
		if (!captionDraftDirty) perform(current => commitSidecar(current, captionFormat, captionSidecar), () => captionImportSummary);
	};
	const applyCaptionFile = (file?: Blob): void => {
		if (captionDraftDirty) return;
		if (!file && !fileService.isDesktop) {
			captionFileRef.current?.click();
			return;
		}
		perform(async (current) => {
			const opened = await openFramescaperCaptionSidecarFile({
				...(file ? { file } : {}), fileService,
			});
			if (!current()) return;
			if (opened === null) {
				captionImportSummary = { key: 'captionFileSelectionCancelled' };
				return;
			}
			setCaptionFormat(opened.format);
			setCaptionSidecar(opened.text);
			await commitSidecar(current, opened.format, opened.text, `${opened.fileName}: `);
		}, () => captionImportSummary);
	};
	const exportSidecar = (): void => perform(async (current) => {
		const exported = exportFramescaperCaptionSidecar({
			project, trackId: captionTrackId, format: captionFormat,
		});
		setCaptionSidecar(exported.text);
		const saved = await saveFramescaperCaptionSidecarFile({
			fileService, format: captionFormat, trackId: captionTrackId, text: exported.text,
		});
		const cancelled = record(saved).cancelled === true;
		if (current() && !cancelled) setCaptionLosses(exported.losses);
		captionImportSummary = cancelled ? { key: 'captionFileSaveCancelled' } : lossSummary(exported.losses.length);
	}, () => captionImportSummary, true);
	let cubeLutSummary: PresentationFeedback = '';
	const importCubeLutFile = (file?: Blob): void => {
		if (blocked || finishingDraftDirty) return;
		if (!file && !fileService.isDesktop) {
			cubeLutFileRef.current?.click();
			return;
		}
		perform(async () => {
			if (!cubeLutRuntime || !cubeLutTarget) throw new Error('Select one cube LUT target first.');
			const runtime = cubeLutRuntime;
			const target = cubeLutTarget;
			const abort = new AbortController();
			cubeLutAbortRef.current = abort;
			const importBody = (body: Blob) => runtime.importCubeLut({ target, file: body, signal: abort.signal });
			try {
				let reference;
				if (!file) {
					if (typeof fileService.chooseFiles !== 'function') {
						throw new Error('Desktop cube LUT file selection is unavailable.');
					}
					const descriptors = await fileService.chooseFiles({ purpose: 'lut', multiple: false });
					if (descriptors[0] === undefined) {
						cubeLutSummary = { key: 'cubeLutSelectionCancelled' };
						return;
					}
					reference = await withFramescaperSidecarFile(fileService, descriptors[0], abort.signal, importBody);
				} else reference = await importBody(file);
				cubeLutSummary = `${cubeLutTarget.label}: ${reference.sha256.slice(0, 12)}`;
			} finally {
				if (cubeLutAbortRef.current === abort) cubeLutAbortRef.current = null;
				}
		}, () => cubeLutSummary);
	};
	const analyzeMotion = (): void => {
		if (!motionRuntime || !motionTarget || blocked || finishingDraftDirty
			|| motionTarget.trackingConflict || motionRangeIssue !== null) return;
		const abort = new AbortController();
		motionAbortRef.current = abort;
		const current = claimOperation();
		setPending(true);
		setMotionProgress(null);
		setStatus('');
		setError('');
		let unmatchedPairs = 0;
		const operation = runAwaitedAudioEditorOperation(run, () => motionRuntime.analyze({
			processorStackId: motionTarget.stackId,
			startFrame: motionStartFrame,
			endFrame: motionEndFrame,
			signal: abort.signal,
			onProgress: progress => {
				if (progress.phase === 'complete') unmatchedPairs = progress.unmatchedPairs ?? 0;
				if (current()) setMotionProgress(progress);
			},
		}));
		void operation.then(() => {
			if (current()) setStatus(unmatchedPairs === 0 ? { key: 'motionAnalysisPublished' }
				: unmatchedPairs === 1 ? { key: 'motionAnalysisUnmatchedOne' }
					: { key: 'motionAnalysisUnmatched', parameters: { count: unmatchedPairs } });
		}, (operationError: unknown) => {
			if (!current()) return;
			if ((operationError as Error)?.name === 'AbortError') {
				setStatus({ key: 'motionAnalysisCancelled' });
			} else {
				setError(feedbackFailure(operationError));
			}
		}).finally(() => {
			if (motionAbortRef.current === abort) motionAbortRef.current = null;
			if (!current()) return;
			setPending(false);
			setMotionProgress(null);
		});
	};
	const selectedAudioTrack = records(record(project).tracks).some(track => track.id === selectedTrackId && track.type === 'audio');
	const applyDialogueChain = (): void => {
		if (!selectedTrackId || !selectedAudioTrack) return;
		perform(() => {
			const profile = profiledNoiseReduction ? parseNoiseProfile(noiseProfileText) : null;
			let chain: ReturnType<typeof createFramescaperDialogueChain>;
			try { chain = createFramescaperDialogueChain({
				id: createStableId('dialogue'),
				sampleRate: projectSampleRate(project),
				...(profile === null ? {} : { noiseReduction: { profile } }),
			}); } catch (cause) { throw noiseProfileFailure(cause); }
			return controller.actions.edit.commit(createFramescaperDialogueChainAddCommand(
				{ scope: 'track', trackId: selectedTrackId }, chain,
			));
		},
			{ key: 'dialogueChainApplied' });
	};

	return <AudioEditorDialogShell
		title={model.title}
		onClose={() => { captionLifetimeRef.current = false; cubeLutAbortRef.current?.abort(); onClose(); }}
		width={820}
		initialFocus={surface === 'dialogue-chain' ? '[data-dialogue-chain-apply] button' : '[data-framescaper-finishing-document]'}
		dataAttributes={{ 'data-framescaper-finishing-dialog': surface }}
		footer={surface !== 'dialogue-chain' ? null : <DialogFooter
			className="audio-editor-dialog-footer"
			rightContent={<span data-dialogue-chain-apply>
				<Button
					variant="primary"
					disabled={blocked || !selectedAudioTrack || (profiledNoiseReduction && !noiseProfileText.trim())}
					onClick={applyDialogueChain}
				>{text(copy, 'applyDialogueChain', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.applyDialogueChain)}</Button>
			</span>}
		/>}
	>
		<div className="audio-editor-framescaper-finishing">
			<p>{model.description}</p>
			{surface === 'color-management' && <p>{
				text(copy, 'finishingBrowserSourceColor', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.finishingBrowserSourceColor)
			}</p>}
			{(editingBlocked || readOnly) && <p role="status">{
				text(copy, 'finishingReadOnly', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.finishingReadOnly)
			}</p>}
			{model.documentEditable && <>
				<label>
					<EditorControlLabel>{text(copy, 'finishingDocument', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.finishingDocument)}</EditorControlLabel>
					<textarea data-framescaper-finishing-document rows={18} maxLength={model.documentCharacterLimit}
						spellCheck={false} value={displayedDocument} disabled={blocked}
						onChange={(event) => {
							const value = event.currentTarget.value;
							setDocumentDraft(value === model.documentText ? null : {
								baseline: documentDraft?.baseline ?? model.documentText, text: value,
							});
						}} />
				</label>
				<button type="button" disabled={blocked} onClick={applyDocument}>{
					text(copy, 'apply', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.apply)
				}</button>
				{documentDirty && <>
					<button type="button" disabled={blocked} onClick={() => { setDocumentDraft(null); setError(''); }}>
						{editingCaptions ? text(copy, 'captionDiscardDraft', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionDiscardDraft)
							: text(copy, 'finishingDiscardDraft', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.finishingDiscardDraft)}
					</button>
					{captionDraftDirty && <p>{text(copy, 'captionResolveDraft', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionResolveDraft)}</p>}
					{finishingDraftDirty && <p>{text(copy, 'finishingResolveDraft', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.finishingResolveDraft)}</p>}
				</>}
			</>}
			{surface === 'captions' && <CaptionSidecarEditor
				blocked={blocked}
				exportBlocked={exportBlocked}
				importBlocked={blocked || captionDraftDirty}
				replaceSelectedTrack={replaceCaptionTrack}
				format={captionFormat}
				trackId={captionTrackId}
				sequenceId={captionSequenceId}
				trackName={captionTrackName}
				language={captionLanguage}
				sidecar={captionSidecar}
				project={project}
				copy={copy}
				onFormat={setCaptionFormat}
				onTrackId={id => { setCaptionTrackId(id); setReplaceCaptionTrack(false); }}
				onReplaceSelectedTrack={setReplaceCaptionTrack}
				onSequenceId={setCaptionSequenceId}
				onTrackName={setCaptionTrackName}
				onLanguage={setCaptionLanguage}
				onSidecar={setCaptionSidecar}
				onImport={importSidecar}
				onExport={exportSidecar}
				onChooseFile={applyCaptionFile}
				fileRef={captionFileRef}
			/>}
			{surface === 'grading-presets' && <CubeLutControls
				blocked={blocked || finishingDraftDirty}
				targets={cubeLutTargets}
				target={cubeLutTarget}
				copy={copy}
				onTarget={setCubeLutTargetToken}
				onChooseFile={importCubeLutFile}
				fileRef={cubeLutFileRef}
			/>}
			{surface === 'motion-tracking' && <MotionAnalysisControls
				blocked={blocked}
				analyzeBlocked={finishingDraftDirty}
				sampleRate={projectSampleRate(project)}
				targets={motionTargets}
				target={motionTarget}
				stackId={motionStackId}
				startFrame={motionStartFrame}
				endFrame={motionEndFrame}
				source={motionSource}
				rangeIssue={motionRangeIssue}
				checkBody={motionRuntime?.checkBody}
				progress={motionProgress}
				pending={pending && motionAbortRef.current !== null}
				copy={copy}
				onStack={setMotionStackId}
				onStartFrame={setMotionStartFrame}
				onEndFrame={setMotionEndFrame}
				onAnalyze={analyzeMotion}
				onCancel={() => { motionAbortRef.current?.abort(); }}
			/>}
			{surface === 'dialogue-chain' && <fieldset disabled={blocked}>
				<legend>{text(copy, 'dialogueChain', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.dialogueChain)}</legend>
				<p>{text(copy, 'dialogueChainOrder', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.dialogueChainOrder)}</p>
				<label><input type="checkbox" checked={profiledNoiseReduction}
					onChange={(event) => setProfiledNoiseReduction(event.currentTarget.checked)} /> <EditorControlLabel>{
					text(copy, 'profiledNoiseReduction', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.profiledNoiseReduction)
				}</EditorControlLabel></label>
				{profiledNoiseReduction && <label><EditorControlLabel>{text(copy, 'noiseProfileDocument',
					FRAMESCAPER_FINISHING_ADDITIONAL_COPY.noiseProfileDocument)}</EditorControlLabel><textarea rows={8}
						spellCheck={false} value={noiseProfileText}
						onChange={(event) => setNoiseProfileText(event.currentTarget.value)} /></label>}
				{!selectedAudioTrack && <p role="status">{text(copy, 'selectAudioTrack', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.selectAudioTrack)}</p>}
			</fieldset>}
			<div role="status" aria-live="polite" aria-atomic="true">{error || status}</div>
			{captionLosses.length > 0 && <CaptionInterchangeLosses copy={copy} losses={captionLosses} />}
		</div>
	</AudioEditorDialogShell>;
}

function captionTracks(value: unknown): Array<Record<string, unknown>> {
	return records(record(value).videoCaptionTracks);
}

function lossSummary(count: number): Exclude<PresentationFeedback, string | { failure: unknown }> {
	return count === 0 ? { key: 'captionNoLosses' } : count === 1 ? { key: 'captionOneLoss' }
		: { key: 'captionManyLosses', parameters: { count } };
}

function projectSampleRate(value: unknown): number {
	const sampleRate = record(value).sampleRate;
	if (!Number.isSafeInteger(sampleRate) || Number(sampleRate) < 1) {
		throw new RangeError('The project sample rate is unavailable.');
	}
	return Number(sampleRate);
}
