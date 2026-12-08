/* SPDX-License-Identifier: AGPL-3.0-only */

import { useMemo } from 'react';
import { formatPresentationMessage } from '../../i18n/presentation-message.ts';
import EditorHelpTooltip from './EditorHelpTooltip.tsx';
import PreferenceCheckbox from './EditorPreferenceCheckbox.tsx';
import { LabeledDropdown } from './inspector/inspector-controls.jsx';
import { exportDialogEmbeddedChapterModel, exportDialogSupportsEmbeddedChapters } from './export-dialog-embedded-chapters.ts';

interface ExportEmbeddedChaptersFieldProps {
	readonly copy: Readonly<{
		embedLabelChapters: string;
		embedLabelChaptersHint: string;
		embedLabelChaptersNoLabels: string;
		embedLabelChaptersOtherSource: string;
		embedLabelChaptersMp3Timing: string;
		embedLabelChaptersM4aConstraints: string;
		embedLabelChaptersCueConstraints: string;
		embeddedChapterTrackOutsideRange: string;
		embeddedChapterTrackIncompatible: string;
		embeddedChapterTrack: string;
		embeddedChapterAllLabelTracks: string;
		panelMarkers: string;
		labels: string;
		helpMenu: string;
	}>;
	readonly settings: Readonly<Record<string, unknown>>;
	readonly project: unknown;
	readonly exporting: boolean;
	readonly onChange: (name: string, value: boolean | string) => void;
}

/** The menu-opened export dialog is the opt-in entry point for chapter metadata. */
export default function ExportEmbeddedChaptersField({
	copy, settings, project, exporting, onChange,
}: ExportEmbeddedChaptersFieldProps) {
	const supported = exportDialogSupportsEmbeddedChapters(settings);
	const { format, sampleRate, range, includeTail, renderAsLoop, embeddedChapterTrack, embedChapters, embedLabelChapters } = settings;
	const model = useMemo(() => supported ? exportDialogEmbeddedChapterModel(project, {
		format, sampleRate, range, includeTail, renderAsLoop, embeddedChapterTrack, embedChapters, embedLabelChapters,
	}) : null, [project, supported, format, sampleRate, range, includeTail, renderAsLoop, embeddedChapterTrack, embedChapters, embedLabelChapters]);
	if (!model) return null;
	const { tracks, track, available, checked, selected } = model;
	const options = tracks.map(({ value, name, availability }) => {
		const trackName = value === 'markers' ? copy.panelMarkers
			: value === 'all-label-tracks' ? copy.embeddedChapterAllLabelTracks : name || copy.labels;
		const key = availability === 'outside-range' ? 'embeddedChapterTrackOutsideRange' : 'embeddedChapterTrackIncompatible';
		return { value, label: availability === 'available' ? trackName
			: formatPresentationMessage(copy, { key, parameters: { name: trackName } }) };
	});
	const hint = selected === 'incompatible'
		? format === 'mp3' ? copy.embedLabelChaptersMp3Timing
			: format === 'aac-m4a' || format === 'he-aac-m4a' ? copy.embedLabelChaptersM4aConstraints : copy.embedLabelChaptersCueConstraints
		: tracks.some(option => option.availability === 'available') ? copy.embedLabelChaptersOtherSource : copy.embedLabelChaptersNoLabels;
	return <>
		<div className="audio-editor-export-check" data-export-field="embedLabelChapters">
			<span aria-hidden="true" />
			<span className="audio-editor-help-label">
				<PreferenceCheckbox
					label={copy.embedLabelChapters}
					checked={checked}
					disabled={exporting || !available}
					onChange={(enabled) => onChange('embedChapters', enabled)}
				/>
				<EditorHelpTooltip subject={copy.embedLabelChapters} description={copy.embedLabelChaptersHint} helpLabel={copy.helpMenu} hook="embedLabelChapters" />
			</span>
		</div>
		{tracks.length > 1 && <div className="audio-editor-export-chapter-track">
			<LabeledDropdown label={copy.embeddedChapterTrack} hook="embeddedChapterTrack" value={track}
				onChange={(value: string) => onChange('embeddedChapterTrack', value)} disabled={exporting}
				options={options} />
		</div>}
		{!available && <p className="audio-editor-panel-hint" data-export-chapters-hint>{hint}</p>}
	</>;
}
