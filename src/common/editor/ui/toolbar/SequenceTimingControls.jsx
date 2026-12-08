/* SPDX-License-Identifier: AGPL-3.0-only */

import React from 'react';
import { TransportButton } from '@soundscaper/design-system/TransportButton';

import {
	formatSequenceTimecode,
	isSequenceDropFrameRate,
	parseSequenceTimecode,
} from '../../sequence-timecode.ts';
import {
	resolveSequenceTimingView,
	sequenceTimecodeLabelAtSample,
} from '../../sequence-timing-model.ts';
import { useAudioEditorTelemetrySelector } from '../DesignSystemRuntime.jsx';
import { createDraftBlurCommitGuard, draftBlurShouldCommit } from '../draft-blur-commit.ts';
import { handleSequenceFieldKeyDown } from './sequence-timing-field-keyboard.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

import SequenceRateField from './SequenceRateField.tsx';

/** Framescaper frame navigation beside the shared time display. */
export function SequenceTimingControls({ project, snapshot, controller, copy, run, blocked = false }) {
	const view = React.useMemo(() => resolveSequenceTimingView(project), [project]);
	const positionFrame = useAudioEditorTelemetrySelector(
		controller,
		(telemetry) => Math.max(0, telemetry.positionFrame || 0),
	);
	const label = sequenceTimecodeLabelAtSample(view, positionFrame, project.sampleRate);
	const sourceReading = controller.actions.video.sourceTimecodeAtSample(positionFrame, view.id);

	return <div
		className="kw-audio-editor__sequence-timecode"
		data-sequence-timecode={label}
		data-source-timecode={sourceReading?.label || ''}
		data-source-origin={sourceReading?.originReported ? 'probed' : 'unknown'}
		role="group"
		aria-label={copy.videoNavigation}
	>
			<span data-sequence-step="previous"><TransportButton
				icon="chevron-left"
				ariaLabel={copy.previousFrame}
				disabled={blocked || Boolean(snapshot.recording)}
				onClick={() => run(() => controller.actions.sequences.stepPlayhead(-1))}
			/></span>
			<span data-sequence-step="next"><TransportButton
				icon="chevron-right"
				ariaLabel={copy.nextFrame}
				disabled={blocked || Boolean(snapshot.recording)}
				onClick={() => run(() => controller.actions.sequences.stepPlayhead(1))}
			/></span>
	</div>;
}

/** Sequence properties live in the project properties panel. */
export function SequenceTimingProjectProperties({ project, snapshot, controller, copy, run }) {
	const [selectedId, setSelectedId] = React.useState(null);
	const sequences = project.sequences || [];
	const activeId = sequences.some(({ id }) => id === selectedId)
		? selectedId : project.primarySequenceId;
	const view = React.useMemo(() => resolveSequenceTimingView(project, activeId), [activeId, project]);
	return <div data-project-sequence-properties>
		{sequences.length > 1 && <label className="kw-audio-editor__sequence-selector">
			<EditorControlLabel>{copy.sequenceTiming}</EditorControlLabel>
			<select value={activeId} onChange={(event) => setSelectedId(event.currentTarget.value)}>
				{sequences.map((sequence) => <option key={sequence.id} value={sequence.id}>{sequence.name}</option>)}
			</select>
		</label>}
		<SequenceTimingEditor
			key={view.id}
			project={project}
			view={view}
			disabled={snapshot.readOnly || snapshot.recording}
			controller={controller}
			copy={copy}
			run={run}
		/>
	</div>;
}

function SequenceTimingEditor({ project, view, disabled, controller, copy, run }) {
	const dropFrameAvailable = isSequenceDropFrameRate(view.rate);
	const [startTimecodeError, setStartTimecodeError] = React.useState(false);
	const [nameDraft, setNameDraft] = React.useState(view.name);
	const multilineName = /[\r\n]/u.test(view.name + nameDraft);
	const NameInput = multilineName ? 'textarea' : 'input';
	const nameBlurGuard = React.useRef(createDraftBlurCommitGuard()).current;
	const timecodeBlurGuard = React.useRef(createDraftBlurCommitGuard()).current;
	React.useEffect(() => setNameDraft(view.name), [view.name]);
	const update = (changes) => run(() => controller.actions.sequences.update(view.id, changes));
	const startLabel = formatSequenceTimecode(view.startTimecode, view.rate, view.dropFrame);
	React.useEffect(() => setStartTimecodeError(false), [startLabel]);

	return <div className="kw-audio-editor__sequence-timing-editor" data-sequence-timing-editor>
		<header>
			<strong>{copy.sequenceTiming}</strong>
		</header>
		<label>
			<EditorControlLabel>{copy.sequenceName}</EditorControlLabel>
			<NameInput
				type={multilineName ? undefined : 'text'}
				rows={multilineName ? 2 : undefined}
				value={nameDraft}
				onChange={(event) => setNameDraft(event.currentTarget.value)}
				disabled={disabled}
				onKeyDown={(event) => {
					if (multilineName && event.key === 'Enter' && event.shiftKey) return;
					handleSequenceFieldKeyDown(event, nameBlurGuard, view.name, () => setNameDraft(view.name));
				}}
				onBlur={() => {
					if (!draftBlurShouldCommit(nameBlurGuard)) return;
					const name = nameDraft.trim() ? nameDraft : view.name;
					setNameDraft(name);
					if (name !== view.name) update({ name });
				}}
			/>
		</label>
		<SequenceRateField
			rate={view.rate}
			sequenceId={view.id}
			placements={project.subsequences}
			disabled={disabled}
			copy={copy}
			onCommit={(rate) => update({ rate, ...(isSequenceDropFrameRate(rate) ? {} : { dropFrame: false }) })}
		/>
		<label className="kw-audio-editor__sequence-drop-frame">
			<input
				type="checkbox"
				checked={view.dropFrame}
				data-sequence-drop-frame={view.dropFrame ? 'true' : 'false'}
				disabled={disabled || !dropFrameAvailable}
				onChange={(event) => update({ dropFrame: event.currentTarget.checked })}
			/>
			<EditorControlLabel>{copy.sequenceDropFrame}</EditorControlLabel>
		</label>
		<label>
			<EditorControlLabel>{copy.sequenceStartTimecode}</EditorControlLabel>
			<input
				type="text"
				inputMode="numeric"
				spellCheck="false"
				key={startLabel}
				defaultValue={startLabel}
				aria-invalid={startTimecodeError ? 'true' : 'false'}
				data-sequence-start-timecode={startLabel}
				disabled={disabled}
				onKeyDown={(event) => handleSequenceFieldKeyDown(event, timecodeBlurGuard, startLabel, () => setStartTimecodeError(false))}
				onBlur={(event) => {
					if (!draftBlurShouldCommit(timecodeBlurGuard)) return;
					const input = event.currentTarget;
					let timecode;
					try {
						timecode = parseSequenceTimecode(input.value.trim(), view.rate, view.dropFrame);
					} catch {
						setStartTimecodeError(true);
						return;
					}
					setStartTimecodeError(false);
					input.value = formatSequenceTimecode(timecode, view.rate, view.dropFrame);
					if (input.value !== startLabel) update({ startTimecode: timecode });
				}}
			/>
		</label>
		{startTimecodeError && <p role="alert">{copy.sequenceTimecodeInvalid}</p>}
		<label className="kw-audio-editor__sequence-timecode-ruler">
			<input
				type="checkbox"
				checked={project.timeDisplay?.format === 'timecode'}
				data-sequence-timecode-ruler={project.timeDisplay?.format === 'timecode' ? 'true' : 'false'}
				disabled={disabled}
				onChange={(event) => run(() => controller.actions.project.setTimeDisplay(
					event.currentTarget.checked ? 'timecode' : 'hh:mm:ss+milliseconds',
				))}
			/>
			<EditorControlLabel>{copy.sequenceTimecodeRuler}</EditorControlLabel>
		</label>
	</div>;
}
