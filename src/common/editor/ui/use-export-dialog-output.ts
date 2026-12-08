/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useMemo, type Dispatch, type SetStateAction } from 'react';

import { exportChapterCount } from '../export-chapters.ts';
import { listLabelExportTracks } from './label-export-dialog-model.ts';
import { formatPresentationMessage } from '../../i18n/presentation-message.ts';
import { exportClipCount } from '../export-clip-boundaries.ts';
import { exportSequenceProject } from '../export-sequence-project.ts';
import { isVideoExportDialogFormat } from './export-dialog-model.js';
import {
	exportDialogOutputNoLabelsHint,
	exportDialogOutputOptions,
	exportDialogOutputValue,
	type ExportDialogOutputContext,
} from './export-dialog-output-options.ts';

type DataRecord = Readonly<Record<string, unknown>>;
type MasteringSequence = ExportDialogOutputContext['masteringSequences'][number];

interface OutputContext<Settings extends DataRecord> {
	readonly project: unknown;
	readonly copy: DataRecord;
	readonly hasSelection: boolean;
	readonly hasLoop: boolean;
	readonly sequences?: readonly MasteringSequence[];
	readonly settings: Settings;
	readonly setSettings: Dispatch<SetStateAction<Settings>>;
}

/** Keep the delivery choice aligned with the outputs the current project can write. */
export function useExportDialogOutput<Settings extends DataRecord>({
	project, copy, hasSelection, hasLoop, sequences, settings, setSettings,
}: OutputContext<Settings>) {
	const videoFormat = isVideoExportDialogFormat(settings.format);
	const singleFileOnly = videoFormat || ['bw64', 'sd2'].includes(String(settings.format));
	// Choosing a mastering sequence selects mix mode. Programme/video formats
	// still cannot deliver the spliced order.
	const masteringSequences = useMemo(() => singleFileOnly ? [] : sequences ?? [], [sequences, singleFileOnly]);
	const deliveredProject = useMemo(() => project !== null && typeof project === 'object'
		? exportSequenceProject(project) : project, [project]);
	const labelTracks = useMemo(() => typeof deliveredProject === 'object' && deliveredProject !== null
		? listLabelExportTracks(deliveredProject).filter(({ labelCount }) => labelCount > 0).map((track, index) => ({
			...track, number: index + 1, chapters: exportChapterCount(deliveredProject, 'labels', track.id),
		})) : [], [deliveredProject]);
	const selectedTrack = labelTracks.find(({ id, chapters }) => id === settings.chapterLabelTrackId && chapters > 0)
		?? labelTracks.find(({ chapters }) => chapters > 0);
	const fallbackLabelChapterCount = useMemo(() => labelTracks.length ? 0
		: exportChapterCount(deliveredProject, 'labels'), [deliveredProject, labelTracks]);
	const labelChapterCount = selectedTrack?.chapters ?? fallbackLabelChapterCount;
	const markerChapterCount = useMemo(() => exportChapterCount(deliveredProject, 'markers'), [deliveredProject]);
	const audioClipCount = useMemo(() => exportClipCount(deliveredProject), [deliveredProject]);
	const context = {
		hasSelection, hasLoop, labelChapterCount, markerChapterCount,
		audioClipCount, singleFileOnly, masteringSequences,
	};
	// A video delivery remains one file over the chosen span.
	const outputValue = exportDialogOutputValue(videoFormat ? { ...settings, mode: 'mix' } : settings);
	const outputOptions = exportDialogOutputOptions(copy, context);
	const outputNoLabelsHint = exportDialogOutputNoLabelsHint(copy, context);

	useEffect(() => {
		if (!hasSelection && settings.range === 'selection') {
			setSettings((current) => ({ ...current, range: 'project' }));
		}
	}, [hasSelection, settings.range, setSettings]);

	useEffect(() => {
		const chosenCount = settings.chapterSource === 'markers' ? markerChapterCount : labelChapterCount;
		if ((settings.mode === 'chapters' && chosenCount < 1)
			|| (settings.mode === 'clips' && audioClipCount < 1)) {
			setSettings((current) => ({ ...current, mode: 'mix' }));
		}
	}, [audioClipCount, labelChapterCount, markerChapterCount, settings.chapterSource, settings.mode, setSettings]);

	useEffect(() => {
		if (!settings.masteringSequenceId) return;
		const chosen = masteringSequences.find(({ id }) => id === settings.masteringSequenceId);
		if (!chosen?.deliverable) setSettings((current) => ({ ...current, masteringSequenceId: '' }));
	}, [masteringSequences, settings.masteringSequenceId, setSettings]);

	const labelChapterOptions = settings.mode === 'chapters' && settings.chapterSource !== 'markers' && selectedTrack
		? labelTracks.map(({ id, name, number, chapters }) => {
			const label = labelTracks.some(track => track.id !== id && track.name === name)
				? formatPresentationMessage(copy, { key: 'numberedLabelTrack', parameters: { name, number } }) : name;
			return chapters ? { value: id, label } : { value: id, disabled: true, label: formatPresentationMessage(copy, {
				key: 'embeddedChapterTrackOutsideRange', parameters: { name: label },
			}) };
		}) : [];
	return { outputValue, outputOptions, outputNoLabelsHint, labelChapterOptions, chapterLabelTrackId: selectedTrack?.id };
}
