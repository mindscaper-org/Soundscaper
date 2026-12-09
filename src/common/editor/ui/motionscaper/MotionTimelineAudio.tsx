/* SPDX-License-Identifier: AGPL-3.0-only */

import { EditorInput, EditorSelect } from '../EditorNativeControls.tsx';
import { useId, useMemo, useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import type { MotionComposition } from '../../motion-composition.ts';
import type { MotionscaperProject } from '../../../../motionscaper/editor-project-types.ts';
import type { MotionscaperProjectCommand } from '../../../../motionscaper/editor-project-commands.ts';
import { createMotionscaperAudioPlacementCommands, type MotionscaperAudioPlacementEdit } from '../../../../motionscaper/editor-audio-placement-commands.ts';
import { parseMotionExactInput as exact, formatMotionExactInput as format, parseMotionNumberInput } from './motion-exact-input.ts';

type AudioField = 'gain' | 'inFrame' | 'outFrame' | 'sourceStart' | 'timeScale' | 'delta';
interface Draft { readonly address: string; readonly fields: Readonly<Partial<Record<AudioField, { readonly basis: string; readonly value: string }>>> }
const appliedFields: Readonly<Record<MotionscaperAudioPlacementEdit['type'], readonly AudioField[]>> = {
	gain: ['gain'], trim: ['inFrame', 'outFrame'], source: ['sourceStart', 'timeScale'], move: ['delta'], enabled: [],
	remove: ['gain', 'inFrame', 'outFrame', 'sourceStart', 'timeScale', 'delta'],
};

export default function MotionTimelineAudio({ copy, project, composition, busy, onEdit }: Readonly<{
	copy: Readonly<Record<string, string>>; project: MotionscaperProject; composition: MotionComposition; busy: boolean;
	onEdit: (commands: readonly MotionscaperProjectCommand[]) => Promise<void>;
}>) {
	const id = useId(); const [selection, setSelection] = useState(''); const [draft, setDraft] = useState<Draft | null>(null);
	const [working, setWorking] = useState(false); const [error, setError] = useState<string | null>(null);
	const hasPlacements = composition.audio.length > 0;
	const assetNames = useMemo(() => hasPlacements ? new Map(project.assets.map(asset => [asset.id, asset.name])) : null, [hasPlacements, project.assets]);
	const placement = composition.audio.find((entry) => entry.id === selection) ?? composition.audio[0];
	if (!placement) return null;
	const address = `${composition.id}/${placement.id}`;
	const saved: Record<AudioField, string> = {
		gain: String(placement.gain.value * 100), inFrame: format(placement.inFrame), outFrame: format(placement.outFrame),
		sourceStart: format(placement.sourceStart), timeScale: format(placement.timeScale), delta: '1',
	};
	const trimBasis = `${saved.inFrame}:${saved.outFrame}`;
	const sourceBasis = `${saved.sourceStart}:${saved.timeScale}`;
	const bases: Record<AudioField, string> = { gain: saved.gain, delta: String(project.revision), inFrame: trimBasis, outFrame: trimBasis, sourceStart: sourceBasis, timeScale: sourceBasis };
	const current = (key: AudioField): string => {
		const field = draft?.address === address ? draft.fields[key] : undefined;
		return field?.basis === bases[key] ? field.value : saved[key];
	};
	const change = (key: AudioField, value: string) => setDraft(previous => ({ address, fields: {
		...(previous?.address === address ? previous.fields : {}), [key]: { basis: bases[key], value },
	} }));
	const edit = (create: () => MotionscaperAudioPlacementEdit) => {
		setError(null); setWorking(true);
		void (async () => {
			try {
				const command = create();
				await onEdit(createMotionscaperAudioPlacementCommands({ project, compositionId: composition.id, edit: command }));
				setDraft(previous => {
					const applied = appliedFields[command.type];
					if (previous?.address !== address || !applied.length) return previous;
					const fields = { ...previous.fields };
					for (const key of applied) delete fields[key];
					return { address, fields };
				});
			}
			catch (failure) { setError(failure instanceof Error ? failure.message : copy.motionscaperFailed!); }
			finally { setWorking(false); }
		})();
	};
	const field = (key: AudioField, label: string) => <label>{label}<EditorInput value={current(key)} onChange={(event) => change(key, event.currentTarget.value)} /></label>;
	return <section data-motion-audio-editor={placement.id} data-motion-gain={placement.gain.value} data-motion-in={`${placement.inFrame.num}/${placement.inFrame.den}`} data-motion-enabled={placement.enabled}>
		<fieldset disabled={busy || working} className="motionscaper-timeline-actions"><legend>{copy.motionscaperAudio}</legend>
			<label htmlFor={`${id}-placement`}>{copy.motionscaperAudioPlacement}</label><EditorSelect id={`${id}-placement`} value={placement.id} onChange={(event) => { setSelection(event.currentTarget.value); setError(null); }}>
				{composition.audio.map((entry, index) => <option key={entry.id} value={entry.id}>{index + 1}: {assetNames?.get(entry.assetId)}</option>)}
			</EditorSelect>
			<label><EditorInput type="checkbox" checked={placement.enabled} onChange={(event) => { const enabled = event.currentTarget.checked; edit(() => ({ type: 'enabled', placementIds: [placement.id], enabled })); }} />{copy.motionscaperAudioEnabled}</label>
			{field('gain', copy.motionscaperBaseGain!)}
			<Button variant="secondary" onClick={() => edit(() => ({ type: 'gain', placementId: placement.id, gain: { ...placement.gain, value: parseMotionNumberInput(current('gain')) / 100 } }))}>{copy.motionscaperApplyGain}</Button>
			{field('delta', copy.motionscaperMoveFrames!)}
			<Button variant="secondary" onClick={() => edit(() => ({ type: 'move', placementIds: [placement.id], deltaFrames: exact(current('delta')) }))}>{copy.motionscaperMove}</Button>
			{field('inFrame', copy.motionscaperInFrame!)}{field('outFrame', copy.motionscaperOutFrame!)}
			<Button variant="secondary" onClick={() => edit(() => ({ type: 'trim', placementId: placement.id, inFrame: exact(current('inFrame')), outFrame: exact(current('outFrame')) }))}>{copy.motionscaperTrim}</Button>
			{field('sourceStart', copy.motionscaperSourceStart!)}{field('timeScale', copy.motionscaperTimeScale!)}
			<Button variant="secondary" onClick={() => edit(() => ({ type: 'source', placementId: placement.id, sourceStart: exact(current('sourceStart')), timeScale: exact(current('timeScale')) }))}>{copy.motionscaperApplyTiming}</Button>
			<Button variant="secondary" onClick={() => edit(() => ({ type: 'remove', placementIds: [placement.id] }))}>{copy.motionscaperRemoveAudio}</Button>
		</fieldset>
		{placement.gain.curve && <p>{copy.motionscaperGainCurveRetained}</p>}
		{error && <p role="alert">{copy.motionscaperEditFailed} {error}</p>}
	</section>;
}
