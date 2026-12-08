import { feedbackFailure, usePresentationFeedback } from '../presentation-feedback.ts';
/* SPDX-License-Identifier: AGPL-3.0-only */

import React, { type FormEvent, useState } from 'react';

import type { FramescaperNativeServicesCopy } from '../framescaper-native-services-copy.ts';
import type {
	FramescaperNativeProjectActionRuntime,
	FramescaperNativeProjectActionSurface,
} from '../framescaper-native-project-actions.ts';
import { findNativeLegacyVideoFormat, NATIVE_LEGACY_VIDEO_FORMATS } from '../../native-legacy-video-formats.ts';
import { NativeMediaImageSequenceError, type NativeMediaImageSequenceRateV1 } from '../../native-media-image-sequence.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

export default function FramescaperNativeProjectActionPanel({
	copy, surface, projectActions, title, sequenceRate,
}: Readonly<{
	readonly copy: FramescaperNativeServicesCopy;
	readonly surface: FramescaperNativeProjectActionSurface;
	readonly projectActions: FramescaperNativeProjectActionRuntime;
	readonly title: string;
	readonly sequenceRate?: NativeMediaImageSequenceRateV1;
}>) {
	const [status, setStatus] = useState<'ready' | 'working' | 'complete'>('ready');
	const [error, setError] = usePresentationFeedback(copy);
	const run = (request?: unknown): void => {
		setStatus('working');
		setError('');
		void projectActions.run(surface, request).then(
			(result) => setStatus(result?.cancelled ? 'ready' : 'complete'),
			(failure: unknown) => {
				setStatus('ready');
				setError(failure instanceof NativeMediaImageSequenceError && failure.detail.length > 0
					? `${failure.message} ${failure.detail.join(', ')}` : feedbackFailure(failure));
			},
		);
	};
	const statusLine = <p role="status" aria-live="polite">{error || (status === 'ready'
		? copy.projectActionReady
		: status === 'working' ? copy.working : copy.projectActionComplete)}</p>;
	if (surface === 'image-sequence-import') {
		return <ImageSequenceImportPanel {...{ copy, title, status, statusLine, run }} />;
	}
	if (surface === 'render-queue-enqueue') {
		return <RenderQueueDeliveryPanel {...{ copy, title, status, statusLine, run, sequenceRate }} />;
	}
	return <section aria-label={title}>
		{statusLine}
		<p><button type="button" disabled={status === 'working'}
			data-framescaper-native-project-action={surface}
			onClick={() => run()}>{copy.projectActionRun}</button></p>
	</section>;
}

interface SpecializedPanelProps {
	readonly copy: FramescaperNativeServicesCopy;
	readonly title: string;
	readonly status: 'ready' | 'working' | 'complete';
	readonly statusLine: React.ReactNode;
	readonly run: (request?: unknown) => void;
}

function ImageSequenceImportPanel({
	copy, title, status, statusLine, run,
}: SpecializedPanelProps) {
	const [num, setNum] = useState('24');
	const [den, setDen] = useState('1');
	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		run({ frameRate: frameRateFromInputs(num, den) });
	};
	return <section aria-label={title}>
		{statusLine}
		<form onSubmit={submit}>
			<RationalRateFields {...{ copy, num, den, setNum, setDen }} prefix="image-sequence" />
			<p><button type="submit" disabled={status === 'working'}
				data-framescaper-native-project-action="image-sequence-import"
			>{copy.projectActionRun}</button></p>
		</form>
	</section>;
}

function RenderQueueDeliveryPanel({
	copy, title, status, statusLine, run, sequenceRate = { num: 24, den: 1 },
}: SpecializedPanelProps & Readonly<{ sequenceRate?: NativeMediaImageSequenceRateV1 }>) {
	const [delivery, setDelivery] = useState<'encoded-mov' | 'png' | 'tiff' | 'openexr'
		| 'webm-vp8' | 'webm-vp9' | 'webm-vp9-alpha' | 'webm-av1'
		| (typeof NATIVE_LEGACY_VIDEO_FORMATS)[number]['id']>('encoded-mov');
	const [quality, setQuality] = useState<'draft' | 'balanced' | 'high'>('draft');
	const [num, setNum] = useState<string>();
	const [den, setDen] = useState<string>();
	const numerator = num ?? String(sequenceRate.num);
	const denominator = den ?? String(sequenceRate.den);
	const sequence = delivery === 'png' || delivery === 'tiff' || delivery === 'openexr';
	const webm = delivery.startsWith('webm-');
	const legacy = findNativeLegacyVideoFormat(delivery);
	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		run(sequence ? {
			kind: 'image-sequence', format: delivery,
			frameRate: frameRateFromInputs(numerator, denominator), preserveAlpha: true,
		} : legacy ? { kind: 'encoded-legacy-video', format: legacy.id } : webm ? { kind: 'encoded-webm', codec: delivery.slice(5), quality } : { kind: 'encoded-mov' });
	};
	return <section aria-label={title}>
		{statusLine}
		<form onSubmit={submit}>
			<p><label><EditorControlLabel>{copy.renderDeliveryFormat}</EditorControlLabel><br />
				<select value={delivery}
					data-framescaper-render-delivery="true"
					onChange={(event) => setDelivery(event.currentTarget.value as typeof delivery)}>
					<option value="encoded-mov">{copy.renderDeliveryMov}</option>
					<option value="webm-vp8">{copy.renderDeliveryVp8}</option>
					<option value="webm-vp9">{copy.renderDeliveryVp9}</option>
					<option value="webm-vp9-alpha">{copy.renderDeliveryVp9Alpha}</option>
					<option value="webm-av1">{copy.renderDeliveryAv1}</option>
					{NATIVE_LEGACY_VIDEO_FORMATS.map(({ id }) =>
						<option key={id} value={id}>{copy[LEGACY_VIDEO_LABELS[id]]}</option>)}
					<option value="png">{copy.renderDeliveryPng}</option>
					<option value="tiff">{copy.renderDeliveryTiff}</option>
					<option value="openexr">{copy.renderDeliveryOpenExr}</option>
				</select>
			</label></p>
			{webm && <p><label><EditorControlLabel>{copy.renderQuality}</EditorControlLabel><br />
				<select value={quality} onChange={(event) => setQuality(event.currentTarget.value as typeof quality)}>
					<option value="draft">{copy.renderQualityDraft}</option>
					<option value="balanced">{copy.renderQualityBalanced}</option>
					<option value="high">{copy.renderQualityHigh}</option>
				</select>
			</label></p>}
			<fieldset disabled={!sequence}>
				<legend>{copy.renderImageSequenceSettings}</legend>
				<RationalRateFields {...{ copy, setNum, setDen }} num={numerator} den={denominator} prefix="render" />
				<p><label><input type="checkbox" checked disabled />
				<EditorControlLabel>{copy.renderPreserveAlpha}</EditorControlLabel></label></p>
				{sequence && <p>{copy.renderAlphaRequired}</p>}
			</fieldset>
			<p><button type="submit" disabled={status === 'working'}
				data-framescaper-native-project-action="render-queue-enqueue"
			>{copy.projectActionRun}</button></p>
		</form>
	</section>;
}

const LEGACY_VIDEO_LABELS = {
	h261: 'renderDeliveryH261', h263: 'renderDeliveryH263', h264: 'renderDeliveryH264',
	'h264-mp4': 'renderDeliveryH264Mp4', 'mpeg2-video': 'renderDeliveryMpeg2Video',
	'mpeg2-program': 'renderDeliveryMpeg2Program', 'mpeg2-transport': 'renderDeliveryMpeg2Transport',
} as const;

function RationalRateFields({
	copy, prefix, num, den, setNum, setDen,
}: Readonly<{
	readonly copy: FramescaperNativeServicesCopy;
	readonly prefix: 'image-sequence' | 'render';
	readonly num: string;
	readonly den: string;
	readonly setNum: (value: string) => void;
	readonly setDen: (value: string) => void;
}>) {
	return <div className="kw-audio-editor-dialog__grid">
		<label><EditorControlLabel>{copy.frameRateNumerator}</EditorControlLabel><br />
			<input type="number" min="1" max="1000000" step="1" required value={num}
				data-framescaper-image-sequence-rate-num={prefix === 'image-sequence' ? 'true' : undefined}
				data-framescaper-render-rate-num={prefix === 'render' ? 'true' : undefined}
				onChange={(event) => setNum(event.currentTarget.value)} />
		</label>
		<label><EditorControlLabel>{copy.frameRateDenominator}</EditorControlLabel><br />
			<input type="number" min="1" max="1000000" step="1" required value={den}
				data-framescaper-image-sequence-rate-den={prefix === 'image-sequence' ? 'true' : undefined}
				data-framescaper-render-rate-den={prefix === 'render' ? 'true' : undefined}
				onChange={(event) => setDen(event.currentTarget.value)} />
		</label>
	</div>;
}

/** User-entered numerator/denominator pairs need not already be in lowest terms. */
function frameRateFromInputs(numerator: string, denominator: string): Readonly<{ num: number; den: number }> {
	const num = Number(numerator), den = Number(denominator);
	if (![num, den].every(value => Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000)) return { num, den };
	let divisor = num, remainder = den;
	while (remainder !== 0) [divisor, remainder] = [remainder, divisor % remainder];
	return { num: num / divisor, den: den / divisor };
}
