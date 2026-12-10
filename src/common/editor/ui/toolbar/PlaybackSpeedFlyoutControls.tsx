/* SPDX-License-Identifier: AGPL-3.0-only */

import { useState } from 'react';
import EditorControlLabel from '../EditorControlLabel.tsx';
import './playback-speed-flyout.css';

const PRESETS = [25, 50, 75, 100, 125, 150, 175, 200];

export default function PlaybackSpeedFlyoutControls({ rate, minimum, maximum, copy, disabled, update }: {
	readonly rate: number;
	readonly minimum: number;
	readonly maximum: number;
	readonly copy: Readonly<Record<string, string>>;
	readonly disabled: boolean;
	readonly update: (rate: number) => void;
}) {
	const percent = Math.round(rate * 10000) / 100;
	const [draft, setDraft] = useState<string | null>(null);
	const commit = (text: string) => {
		setDraft(null);
		const next = Number(text) / 100;
		if (!disabled && text.trim() && Number.isFinite(next) && next >= minimum && next <= maximum && next !== rate) update(next);
	};
	return <>
		<div className="kw-audio-editor__play-at-speed-slider">
			<EditorControlLabel>{copy.playbackSpeed}</EditorControlLabel>
			<input type="range" min={minimum} max={maximum} step="0.01" value={rate}
				aria-label={copy.playbackSpeed} disabled={disabled}
				onChange={event => update(Number(event.currentTarget.value))}
				onDoubleClick={event => {
					if (disabled) return;
					event.preventDefault(); event.stopPropagation(); update(1);
				}} />
			<input type="number" className="kw-audio-editor__play-at-speed-percent"
				min={minimum * 100} max={maximum * 100} step="any" aria-label={copy.playbackSpeedPercent}
				value={draft ?? percent} disabled={disabled}
				onChange={event => setDraft(event.currentTarget.value)}
				onBlur={event => commit(event.currentTarget.value)}
				onKeyDown={event => {
					if (event.nativeEvent.isComposing) return;
					if (event.key === 'Enter') {
						event.preventDefault(); event.stopPropagation(); commit(event.currentTarget.value);
					} else if (event.key === 'Escape' && draft !== null) {
						event.preventDefault(); event.stopPropagation(); setDraft(null);
					}
				}} />
		</div>
		<div className="kw-audio-editor__play-at-speed-presets" role="group" aria-label={copy.playbackSpeedPresets}>
			{PRESETS.map(preset => <button key={preset} type="button" aria-pressed={preset === percent}
				disabled={disabled || preset < minimum * 100 || preset > maximum * 100}
				onClick={() => update(preset / 100)}>{preset}%</button>)}
		</div>
	</>;
}
