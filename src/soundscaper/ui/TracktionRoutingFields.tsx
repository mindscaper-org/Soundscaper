/* SPDX-License-Identifier: AGPL-3.0-only */

import { useState } from 'react';

import { TRACK_COPY_BY_LOCALE } from '../../common/i18n/track-copy.js';
import type { TracktionTrackView } from '../tracktion-project-contract.ts';
import { readTracktionRoutingTrackId, readTracktionTrackOutput, type TracktionCompressor,
	type TracktionMixerEdit, type TracktionTrackRouting } from '../tracktion-routing-contract.ts';
import { TracktionEditForm } from './TracktionEditForm.tsx';

const copy = TRACK_COPY_BY_LOCALE.en;
const defaultCompressor: TracktionCompressor = { detectorTrackId: null, thresholdDb: -20, slope: 0.25, attackMs: 10, releaseMs: 100, enabled: true };

export function TracktionRoutingFields({ trackId, tracks, routing, busy, onApply }: {
	readonly trackId: string;
	readonly tracks: readonly TracktionTrackView[];
	readonly routing: TracktionTrackRouting;
	readonly busy: boolean;
	readonly onApply: (edit: TracktionMixerEdit) => void;
}) {
	const [output, setOutput] = useState<string>(routing.output);
	const choices = tracks.filter(({ id }) => id !== trackId).map(({ id, name }) => <option key={id} value={id}>{name}</option>);
	const settings = routing.compressor ?? defaultCompressor;

	function applyCompressor(fields: FormData): void {
		const detector = fields.get('detector');
		onApply({ kind: 'setTrackCompressor', compressor: {
			detectorTrackId: detector === '' ? null : readTracktionRoutingTrackId(detector),
			thresholdDb: Number(fields.get('threshold')), slope: Number(fields.get('slope')) / 100,
			attackMs: Number(fields.get('attack')), releaseMs: Number(fields.get('release')), enabled: fields.has('enabled'),
		} });
	}

	return <>
		<TracktionEditForm onApply={() => onApply({ kind: 'setTrackOutput', output: readTracktionTrackOutput(output) })}>
			<fieldset disabled={busy || routing.output === 'submix'}>
				<legend>{copy.tracktionRouting}</legend>
				<p><label>{copy.tracktionTrackOutput} <select value={output} onChange={(event) => setOutput(event.currentTarget.value)}>
					{routing.output === 'device' && <option value="device">{copy.tracktionCurrentDevice}</option>}
					{routing.output === 'submix' && <option value="submix">{copy.tracktionFolderSubmix}</option>}
					<option value="main">{copy.tracktionMainMix}</option>
					<option value="none">{copy.tracktionNoOutput}</option>
					{choices}
				</select></label></p>
				<button type="submit" disabled={output === routing.output}>{copy.tracktionApplyOutput}</button>
			</fieldset>
		</TracktionEditForm>
		<TracktionEditForm onApply={applyCompressor}>
			<fieldset disabled={busy || !routing.compressorEditable}>
				<legend>{copy.tracktionCompressor}</legend>
				{routing.compressorEditable ? <>
					<p><label>{copy.tracktionCompressorSidechain} <select name="detector" defaultValue={settings.detectorTrackId ?? ''}>
						<option value="">{copy.tracktionCompressorOwnInput}</option>
						{choices}
					</select></label></p>
					<p><label>{copy.tracktionCompressorThreshold} <input name="threshold" type="number" min="-40" max="0" step="any" required defaultValue={settings.thresholdDb} /></label></p>
					<p><label>{copy.tracktionCompressorSlope} <input name="slope" type="number" min="0" max="95" step="any" required defaultValue={settings.slope * 100} /></label></p>
					<p><label>{copy.tracktionCompressorAttack} <input name="attack" type="number" min="0.3" max="200" step="any" required defaultValue={settings.attackMs} /></label></p>
					<p><label>{copy.tracktionCompressorRelease} <input name="release" type="number" min="10" max="300" step="any" required defaultValue={settings.releaseMs} /></label></p>
					<p><label><input name="enabled" type="checkbox" defaultChecked={settings.enabled} /> {copy.tracktionCompressorEnabled}</label></p>
					<button type="submit">{copy.tracktionApplyCompressor}</button>{' '}
					{routing.compressor && <button type="button" onClick={() => onApply({ kind: 'setTrackCompressor', compressor: null })}>{copy.tracktionRemoveCompressor}</button>}
				</> : <p>{copy.tracktionCompressorUnavailable}</p>}
			</fieldset>
		</TracktionEditForm>
	</>;
}
