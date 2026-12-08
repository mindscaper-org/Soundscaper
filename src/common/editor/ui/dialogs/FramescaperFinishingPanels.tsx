/* SPDX-License-Identifier: AGPL-3.0-only */

import { motionProgressLabel } from './framescaper-motion-progress-label.ts';
import { FRAMESCAPER_FINISHING_ADDITIONAL_COPY } from '../../../i18n/editor-framescaper-finishing-additional-copy.ts';

import React, { useEffect, useState } from 'react';

import MotionSourceFrameTimeCodeField from './MotionSourceFrameTimeCodeField.tsx';
import type { VideoCaptionInterchangeFormatV1, VideoCaptionInterchangeLossV1 } from '../../video-caption-interchange-contract-v27.ts';
import type {
	analysisRangeIssue,
	FramescaperMotionAnalysisActionsFinishing,
	FramescaperMotionAnalysisProgress,
	FramescaperMotionAnalysisTarget,
} from '../../../../framescaper/editor-motion-analysis-actions-finishing.ts';
import type { FramescaperCubeLutTarget } from '../../../../framescaper/editor-cube-lut-actions-finishing.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';
import { formatLocalizedTemplate } from '../localization-template.ts';

/**
 * The field panels the Framescaper finishing dialog composes, split out of the
 * dialog when it outgrew the maintainability ceiling. Each is a fieldset the
 * dialog places in its body; the dialog's own confirm action lives in the
 * shared footer instead.
 */

const CAPTION_FORMATS = Object.freeze([
	Object.freeze({ value: 'srt' as const, label: 'SRT' }),
	Object.freeze({ value: 'webvtt' as const, label: 'WebVTT' }),
	Object.freeze({ value: 'imsc1.1' as const, label: 'IMSC 1.1' }),
]);

export function CubeLutControls(props: Readonly<{
	readonly blocked: boolean;
	readonly targets: readonly FramescaperCubeLutTarget[];
	readonly target: FramescaperCubeLutTarget | null;
	readonly copy: Readonly<Record<string, string>>;
	readonly onTarget: (value: string) => void;
	readonly onChooseFile: (file?: Blob) => void;
	readonly fileRef: React.RefObject<HTMLInputElement | null>;
}>) {
	return <fieldset disabled={props.blocked}>
		<legend>{text(props.copy, 'cubeLutImport', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.cubeLutImport)}</legend>
		<label><EditorControlLabel>{text(props.copy, 'cubeLutTarget', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.cubeLutTarget)}</EditorControlLabel><select
			value={props.target ? targetToken(props.target) : ''}
			disabled={props.blocked || props.targets.length === 0}
			onChange={(event) => props.onTarget(event.currentTarget.value)}>
			{props.targets.map((target) => <option key={targetToken(target)} value={targetToken(target)}>{
				target.label
			}</option>)}
		</select></label>
		<button type="button" disabled={props.blocked || props.target === null}
			onClick={() => { props.onChooseFile(); }}>{
			text(props.copy, 'cubeLutChooseFile', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.cubeLutChooseFile)
		}</button>
		<input ref={props.fileRef} type="file" accept=".cube,text/plain" hidden
			data-framescaper-cube-lut-file onChange={(event) => {
				const file = event.currentTarget.files?.[0] ?? null;
				event.currentTarget.value = '';
				if (file) props.onChooseFile(file);
			}} />
		{props.targets.length === 0 && <p role="status">{
			text(props.copy, 'cubeLutTargetMissing', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.cubeLutTargetMissing)
		}</p>}
	</fieldset>;
}

export function CaptionSidecarEditor(props: Readonly<{
	readonly blocked: boolean;
	readonly exportBlocked: boolean;
	readonly importBlocked: boolean;
	readonly replaceSelectedTrack: boolean;
	readonly format: VideoCaptionInterchangeFormatV1;
	readonly trackId: string;
	readonly sequenceId: string;
	readonly trackName: string;
	readonly language: string;
	readonly sidecar: string;
	readonly project: unknown;
	readonly copy: Readonly<Record<string, string>>;
	readonly onFormat: (value: VideoCaptionInterchangeFormatV1) => void;
	readonly onTrackId: (value: string) => void;
	readonly onReplaceSelectedTrack: (value: boolean) => void;
	readonly onSequenceId: (value: string) => void;
	readonly onTrackName: (value: string) => void;
	readonly onLanguage: (value: string) => void;
	readonly onSidecar: (value: string) => void;
	readonly onImport: () => void;
	readonly onExport: () => void;
	readonly onChooseFile: (file?: Blob) => void;
	readonly fileRef: React.RefObject<HTMLInputElement | null>;
	}>) {
	const hasExportTrack = records(record(props.project).videoCaptionTracks).some(({ id }) => id === props.trackId);
	return <fieldset disabled={props.exportBlocked}>
		<legend>{text(props.copy, 'captionSidecarInterchange', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionSidecarInterchange)}</legend>
		<label><EditorControlLabel>{text(props.copy, 'format', 'Format')}</EditorControlLabel><select value={props.format} onChange={(event) => props.onFormat(
			event.currentTarget.value as VideoCaptionInterchangeFormatV1,
		)}>{CAPTION_FORMATS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
		<label><EditorControlLabel>{text(props.copy, 'captionTrackId', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionTrackId)}</EditorControlLabel><input value={props.trackId}
			onChange={(event) => props.onTrackId(event.currentTarget.value)} /></label>
		<label><EditorControlLabel>{text(props.copy, 'sequence', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.sequence)}</EditorControlLabel><select value={props.sequenceId} disabled={props.blocked}
			onChange={(event) => props.onSequenceId(event.currentTarget.value)}>{
			sequenceIds(props.project).map((id) => <option key={id} value={id}>{id}</option>)
		}</select></label>
		<label><EditorControlLabel>{text(props.copy, 'captionTrackName', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionTrackName)}</EditorControlLabel><input value={props.trackName} disabled={props.blocked}
			onChange={(event) => props.onTrackName(event.currentTarget.value)} /></label>
		<label><EditorControlLabel>{text(props.copy, 'language', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.language)}</EditorControlLabel><input value={props.language} disabled={props.blocked}
			onChange={(event) => props.onLanguage(event.currentTarget.value)} /></label>
		<label><EditorControlLabel>{text(props.copy, 'captionSidecarText', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionSidecarText)}</EditorControlLabel><textarea rows={10} maxLength={16 * 1024 * 1024} disabled={props.blocked}
			value={props.sidecar} onChange={(event) => props.onSidecar(event.currentTarget.value)} /></label>
		{hasExportTrack && !props.blocked && <label>
			<input type="checkbox" checked={props.replaceSelectedTrack} disabled={props.importBlocked}
				onChange={event => props.onReplaceSelectedTrack(event.currentTarget.checked)} />
			<EditorControlLabel>{text(props.copy, 'captionReplaceSelectedTrack', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionReplaceSelectedTrack)}</EditorControlLabel>
		</label>}
		<div><button type="button" disabled={props.importBlocked} onClick={() => { props.onChooseFile(); }}>{
			text(props.copy, 'captionChooseSidecarFile', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionChooseSidecarFile)
		}</button><button type="button" disabled={props.importBlocked} onClick={props.onImport}>{
			text(props.copy, 'captionImportSidecar', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionImportSidecar)
		}</button><button type="button" disabled={!hasExportTrack} onClick={props.onExport}>{
			text(props.copy, 'captionExportSelectedTrack', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionExportSelectedTrack)
		}</button><input ref={props.fileRef} type="file"
			accept=".srt,.vtt,.webvtt,.ttml,.imsc,.xml,text/vtt,application/x-subrip,application/ttml+xml"
			hidden data-framescaper-caption-file onChange={(event) => {
				const file = event.currentTarget.files?.[0] ?? null;
				event.currentTarget.value = '';
				if (file) props.onChooseFile(file);
			}} /></div>
		<p>{text(props.copy, 'captionBurnInExport', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionBurnInExport)}</p>
	</fieldset>;
}

const CAPTION_LOSS_PAGE_SIZE = 20;

export function CaptionInterchangeLosses({ copy, losses }: Readonly<{
	copy: Readonly<Record<string, string>>;
	losses: readonly VideoCaptionInterchangeLossV1[];
}>) {
	const [page, setPage] = useState(0);
	useEffect(() => { setPage(0); }, [losses]);
	const start = page * CAPTION_LOSS_PAGE_SIZE;
	const end = Math.min(start + CAPTION_LOSS_PAGE_SIZE, losses.length);
	return <details>
		<summary>{text(copy, 'captionLossDetails', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionLossDetails)}</summary>
		<ol start={start + 1}>{losses.slice(start, end).map(({ path, code, message }, index) => (
			<li key={`${path}:${code}:${start + index}`}><code>{path}</code> {message}</li>
		))}</ol>
		{losses.length > CAPTION_LOSS_PAGE_SIZE && <div>
			<button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
				{text(copy, 'captionLossPrevious', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionLossPrevious)}
			</button>
			<span aria-live="polite">{start + 1}–{end} / {losses.length}</span>
			<button type="button" disabled={end >= losses.length} onClick={() => setPage(page + 1)}>
				{text(copy, 'captionLossNext', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.captionLossNext)}
			</button>
		</div>}
	</details>;
}

export function MotionAnalysisControls(props: Readonly<{
	readonly blocked: boolean;
	readonly analyzeBlocked: boolean;
	readonly sampleRate?: number;
	readonly targets: readonly FramescaperMotionAnalysisTarget[];
	readonly target: FramescaperMotionAnalysisTarget | null;
	readonly stackId: string;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly source: unknown;
	readonly rangeIssue: ReturnType<typeof analysisRangeIssue>;
	readonly checkBody: FramescaperMotionAnalysisActionsFinishing['checkBody'] | undefined;
	readonly progress: FramescaperMotionAnalysisProgress | null;
	readonly pending: boolean;
	readonly copy: Readonly<Record<string, string>>;
	readonly onStack: (value: string) => void;
	readonly onStartFrame: (value: number) => void;
	readonly onEndFrame: (value: number) => void;
	readonly onAnalyze: () => void;
	readonly onCancel: () => void;
}>) {
	const reference = props.target?.freshness === 'current' ? props.target.reference : undefined;
	const { checkBody, pending, copy } = props;
	const [checkedBody, setCheckedBody] = useState<{
		reference: NonNullable<typeof reference>; status: 'available' | 'missing' | 'invalid';
	} | null>(null);
	useEffect(() => {
		if (!reference || !checkBody || pending) return undefined;
		let current = true;
		void checkBody(reference).then(
			(status) => { if (current) setCheckedBody({ reference, status }); },
			() => { if (current) setCheckedBody({ reference, status: 'invalid' }); },
		);
		return () => { current = false; };
	}, [reference, checkBody, pending]);
	const bodyStatus = checkedBody?.reference === reference ? checkedBody?.status : undefined;
	const rangeKeys = { short: 'motionAnalysisRangeShort', long: 'motionAnalysisRangeLong', outside: 'motionAnalysisRangeOutside' } as const;
	const targetStatus = motionAnalysisStatus(props, reference, bodyStatus);
	const statusKey = props.target?.trackingConflict ? 'motionAnalysisTrackerConflict'
		: props.rangeIssue !== null ? rangeKeys[props.rangeIssue] : null;
	return <fieldset disabled={props.blocked && !props.pending}>
		<legend>{text(props.copy, 'motionAnalysisExecution', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisExecution)}</legend>
		{props.targets.length === 0 ? <p role="status">{
			text(props.copy, 'motionAnalysisTargetMissing', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisTargetMissing)
		}</p> : <>
			<label><EditorControlLabel>{text(props.copy, 'motionAnalysisTarget', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisTarget)}</EditorControlLabel>
				<select value={props.stackId} disabled={props.blocked} onChange={(event) => props.onStack(
					event.currentTarget.value,
				)}>{props.targets.map((target) => <option key={target.stackId} value={target.stackId}>{
					`${target.sourceName} — ${target.stackId}`
				}</option>)}</select></label>
			<label><EditorControlLabel>{text(props.copy, 'motionAnalysisStartFrame', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisStartFrame)}</EditorControlLabel>
				<MotionSourceFrameTimeCodeField label={text(props.copy, 'motionAnalysisStartFrame', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisStartFrame)}
					value={props.startFrame} source={props.source} sampleRate={props.sampleRate ?? 48_000}
					minimum={0} maximum={Math.max(0, props.endFrame - 1)}
					disabled={props.blocked} onChange={props.onStartFrame} /></label>
			<label><EditorControlLabel>{text(props.copy, 'motionAnalysisEndFrame', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisEndFrame)}</EditorControlLabel>
				<MotionSourceFrameTimeCodeField label={text(props.copy, 'motionAnalysisEndFrame', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisEndFrame)}
					value={props.endFrame} source={props.source} sampleRate={props.sampleRate ?? 48_000}
					minimum={props.startFrame + 1} maximum={Number(record(props.source).sourceFrameCount)}
					disabled={props.blocked} onChange={props.onEndFrame} /></label>
			<p role="status">{statusKey === null ? targetStatus : text(copy, statusKey, FRAMESCAPER_FINISHING_ADDITIONAL_COPY[statusKey])}</p>
			<button type="button" data-framescaper-motion-analyze
				disabled={props.blocked || props.analyzeBlocked || statusKey !== null} onClick={props.onAnalyze}>{
				props.target?.freshness === 'missing'
					? text(props.copy, 'motionAnalysisAnalyze', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisAnalyze)
					: text(props.copy, 'motionAnalysisRecompute', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisRecompute)
			}</button>
			<button type="button" data-framescaper-motion-cancel disabled={!props.pending} onClick={props.onCancel}>{
				text(props.copy, 'cancel', 'Cancel')
			}</button>
			{props.progress && <div role="status" aria-live="polite"><progress
				value={props.progress.completed} max={Math.max(1, props.progress.total)} /> {
					motionProgressLabel(props.progress, props.copy)
				}</div>}
		</>}
	</fieldset>;
}

function motionAnalysisStatus(
	props: Parameters<typeof MotionAnalysisControls>[0],
	reference: FramescaperMotionAnalysisTarget['reference'],
	availability: 'available' | 'missing' | 'invalid' | undefined,
): string {
	const { copy, startFrame, endFrame, target } = props;
	if (!reference) return freshnessLabel(copy, target?.freshness ?? 'missing');
	if (availability !== 'available') {
		const key = availability === 'missing' ? 'motionAnalysisBodyMissing'
			: availability === 'invalid' ? 'motionAnalysisBodyInvalid' : 'motionAnalysisChecking';
		return text(copy, key, FRAMESCAPER_FINISHING_ADDITIONAL_COPY[key]);
	}
	if (reference.startFrame === startFrame && reference.endFrame === endFrame) return freshnessLabel(copy, 'current');
	return formatLocalizedTemplate(text(copy, 'motionAnalysisDraftRange', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisDraftRange), {
		start: reference.startFrame, last: reference.endFrame - 1,
	});
}

export function targetToken(target: Readonly<{ readonly kind: string; readonly id: string }>): string {
	return `${target.kind}:${target.id}`;
}

function freshnessLabel(
	copy: Readonly<Record<string, string>>,
	value: FramescaperMotionAnalysisTarget['freshness'],
): string {
	if (value === 'current') return text(copy, 'motionAnalysisCurrent', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisCurrent);
	if (value === 'stale') return text(copy, 'motionAnalysisStale', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisStale);
	return text(copy, 'motionAnalysisMissing', FRAMESCAPER_FINISHING_ADDITIONAL_COPY.motionAnalysisMissing);
}

export function sequenceIds(value: unknown): string[] {
	return records(record(value).sequences).flatMap(({ id }) => typeof id === 'string' ? [id] : []);
}

export function records(value: unknown): Array<Record<string, unknown>> {
	return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => (
		Boolean(item) && typeof item === 'object' && !Array.isArray(item)
	)) : [];
}

export function record(value: unknown): Record<string, unknown> {
	return value && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown> : {};
}

export function text(copy: Readonly<Record<string, string>>, key: string, fallback: string): string {
	return copy[`ui.framescaperFinishing.${key}`] || copy[key] || fallback;
}
