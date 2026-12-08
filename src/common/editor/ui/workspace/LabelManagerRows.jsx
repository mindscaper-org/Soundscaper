

import { useEffect, useRef, useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import { formatPresentationMessage } from '../../../i18n/presentation-message.ts';

import AudioEditorTimeCodeInput from '../AudioEditorTimeCodeInput.tsx';
import {
	cancelDraftEditOnEscape,
	createDraftBlurCommitGuard,
	draftBlurShouldCommit,
} from '../draft-blur-commit.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

export function LabelManagerRow({ label, sampleRate, frameRate = 24, controller, copy, disabled, run,
	onRemoving = /** @type {null | ((control: HTMLElement) => void)} */ (null) }) {
	const [title, setTitle] = useState(label.title || '');
	const selectAction = copy.select || copy.selection;
	const startSeconds = (label.startFrame / sampleRate).toFixed(3);
	const endSeconds = (label.endFrame / sampleRate).toFixed(3);
	const timing = `${startSeconds}–${endSeconds} ${copy.annotationSecondsUnit}`;
	const selectName = formatPresentationMessage(copy, {
		key: 'selectLabelRange', parameters: { action: selectAction, label: title.trim() || copy.untitledLabel, timing },
	});
	const mutationDisabled = disabled || label.locked === true;
	const blurCommitGuard = useRef(createDraftBlurCommitGuard()).current;
	useEffect(() => {
		setTitle(label.title || '');
	}, [label.title]);
	const commitTitle = () => {
		if (mutationDisabled) return;
		if (!draftBlurShouldCommit(blurCommitGuard)) return;
		if (title !== label.title) run(() => controller.actions.labels.update(label.trackId, label.id, { title }));
	};
	const updateRange = (edge, value) => {
		if (mutationDisabled) return;
		const startFrame = edge === 'start' ? value : label.startFrame;
		const endFrame = edge === 'end' ? value : label.endFrame;
		if (startFrame === label.startFrame && endFrame === label.endFrame) return;
		run(() => controller.actions.labels.update(label.trackId, label.id, { startFrame, endFrame }));
	};
	return (
		<li data-label-id={label.id} data-track-id={label.trackId}>
			<div className="kw-audio-editor__label-manager-heading">
				<textarea
					aria-label={`${copy.labelTitle || copy.trackName}: ${label.trackName}`}
					rows={Math.min(4, title.split('\n').length)}
					value={title}
					disabled={mutationDisabled}
					onChange={(event) => setTitle(event.currentTarget.value)}
					onBlur={commitTitle}
					onKeyDown={(event) => {
						if (event.nativeEvent?.isComposing) return;
						if (event.key === 'Enter' && !event.shiftKey) {
							event.preventDefault();
							event.stopPropagation();
							event.currentTarget.blur();
						} else if (event.key === 'Escape') {
							cancelDraftEditOnEscape(blurCommitGuard, event, () => setTitle(label.title || ''));
						}
					}}
				/>
				<button
					type="button"
					className="kw-audio-editor__workspace-panel-close"
					aria-label={`${copy.deleteLabel || copy.liftDelete}: ${title || copy.untitledLabel}`}
					disabled={mutationDisabled}
					onClick={(event) => { onRemoving?.(event.currentTarget); run(() => controller.actions.labels.remove(label.trackId, label.id)); }}
				>×</button>
			</div>
			<small>{label.trackName}</small>
			<div className="kw-audio-editor__label-manager-range">
				<label><EditorControlLabel>{copy.selectionStart || copy.clipStart}</EditorControlLabel><AudioEditorTimeCodeInput
					label={copy.selectionStart || copy.clipStart} value={label.startFrame}
					unit="samples" rate={sampleRate} frameRate={frameRate} format="hh:mm:ss+milliseconds"
					directEntryUnit="seconds" directEntryPrecision={3}
					maximum={label.endFrame} disabled={mutationDisabled}
					onCommit={(value) => updateRange('start', value)} /></label>
				<label><EditorControlLabel>{copy.selectionEnd || copy.clipDuration}</EditorControlLabel><AudioEditorTimeCodeInput
					label={copy.selectionEnd || copy.clipDuration} value={label.endFrame}
					unit="samples" rate={sampleRate} frameRate={frameRate} format="hh:mm:ss+milliseconds"
					directEntryUnit="seconds" directEntryPrecision={3}
					minimum={label.startFrame} disabled={mutationDisabled}
					onCommit={(value) => updateRange('end', value)} /></label>
			</div>
			<Button variant="secondary" aria-label={selectName} disabled={disabled} onClick={() => run(() => controller.actions.labels.select(label.trackId, label.id, { seek: true }))}>{selectAction}</Button>
		</li>
	);
}

export function MetadataEditorField({ name, label, value, disabled, onCommit, multiline = false }) {
	const multilineField = multiline || /[\r\n]/u.test(String(value ?? ''));
	const [draft, setDraft] = useState(value);
	const blurCommitGuard = useRef(createDraftBlurCommitGuard()).current;
	useEffect(() => setDraft(value), [value]);
	const commit = () => {
		if (!draftBlurShouldCommit(blurCommitGuard)) return;
		if (draft !== value) onCommit(draft);
	};
	const Field = multilineField ? 'textarea' : 'input';
	return (
		<label>
			<EditorControlLabel>{label}</EditorControlLabel>
			<Field
				name={name}
				value={draft}
				rows={multilineField ? 3 : undefined}
				disabled={disabled}
				onChange={(event) => setDraft(event.currentTarget.value)}
				onBlur={commit}
				onKeyDown={(event) => {
					if (event.nativeEvent?.isComposing) return;
					if (event.key === 'Enter' && !multilineField) event.currentTarget.blur();
					else if (event.key === 'Escape') {
						cancelDraftEditOnEscape(
							blurCommitGuard,
							event,
							() => setDraft(value),
						);
					}
				}}
			/>
		</label>
	);
}
