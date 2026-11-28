/* SPDX-License-Identifier: AGPL-3.0-only */

import { useRef } from 'react';

import { CLIP_INTERACTIONS_COPY_BY_LOCALE } from '../../common/i18n/editor-clip-interactions-copy.ts';
import { PROJECT_COMMAND_COPY_BY_LOCALE } from '../../common/i18n/project-command-copy.js';
import { TRACK_COPY_BY_LOCALE } from '../../common/i18n/track-copy.js';
import type { TracktionTrackView } from '../tracktion-project-contract.ts';
import type { TracktionMixerEdit, TracktionTrackRouting } from '../tracktion-routing-contract.ts';
import { TracktionEditForm } from './TracktionEditForm.tsx';
import { TracktionRoutingFields } from './TracktionRoutingFields.tsx';
import { useTracktionEditRetryFocus } from './useTracktionEditRetryFocus.ts';
import { useTracktionModalDialog } from './useTracktionModalDialog.ts';

const copy = TRACK_COPY_BY_LOCALE.en;

export function TracktionMixerDialog({ track, tracks, routing, busy, failure, onApply, onDismiss }: {
	readonly track: TracktionTrackView;
	readonly tracks: readonly TracktionTrackView[];
	readonly routing: TracktionTrackRouting;
	readonly busy: boolean;
	readonly failure: string;
	readonly onApply: (edit: TracktionMixerEdit) => void;
	readonly onDismiss: () => void;
}) {
	const dialog = useTracktionModalDialog();
	const { mix } = routing;
	const rememberFocusedField = useTracktionEditRetryFocus(dialog, busy, failure);
	const gainEdited = useRef(false);

	function edit(change: TracktionMixerEdit): void {
		if (busy) return;
		rememberFocusedField();
		onApply(change);
	}

	return <dialog ref={dialog} aria-label={copy.mixer} onCancel={(event) => {
		event.preventDefault();
		if (!busy) onDismiss();
	}}>
		<h2>{copy.mixer}</h2>
		<TracktionEditForm onApply={(fields) => edit({ kind: 'setTrackMix',
			gainDb: gainEdited.current ? Number(fields.get('gainDb')) : mix.gainDb, pan: Number(fields.get('pan')),
			muted: fields.has('muted'), solo: fields.has('solo') })}>
			<fieldset disabled={busy}>
				<legend>{track.name}</legend>
				<p><label>{copy.gain} <input name="gainDb" type="number" required min="-100" max="6" step="any"
					defaultValue={Math.round(mix.gainDb * 1000) / 1000} onInput={() => { gainEdited.current = true; }} /> dB</label></p>
				<p><label>{copy.pan} <input name="pan" type="number" required min="-1" max="1" step="any" defaultValue={mix.pan} /></label></p>
				<p><label><input name="muted" type="checkbox" defaultChecked={mix.muted} /> {copy.mute}</label>{' '}
					<label><input name="solo" type="checkbox" defaultChecked={mix.solo} /> {copy.solo}</label></p>
			</fieldset>
			{failure && <p role="alert">{failure}</p>}
			<button type="submit" disabled={busy}>{CLIP_INTERACTIONS_COPY_BY_LOCALE.en.apply}</button>
		</TracktionEditForm>
		<TracktionRoutingFields trackId={track.id} tracks={tracks} routing={routing} busy={busy} onApply={edit} />
		<button type="button" disabled={busy} onClick={onDismiss}>{PROJECT_COMMAND_COPY_BY_LOCALE.en.cancel}</button>
	</dialog>;
}
