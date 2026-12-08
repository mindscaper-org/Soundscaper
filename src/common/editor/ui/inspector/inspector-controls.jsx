import { useEffect, useRef, useState } from 'react';
import { Dropdown } from '@soundscaper/design-system/Dropdown';
import { TextInput } from '@soundscaper/design-system/TextInput';
import { BoundedTextInput } from './BoundedTextInput.tsx';

import PreferenceCheckbox from '../EditorPreferenceCheckbox.tsx';
import { cancelDraftEditOnEscape, createDraftBlurCommitGuard, draftBlurShouldCommit } from '../draft-blur-commit.ts';
import { observeNativeDraftSelection } from './native-draft-selection.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

export function CommitField({ label, name, value, type = 'text', min = undefined, max = undefined, step = undefined, disabled, readOnly, multiline, multilineCommitOnEnter = false, hookName = 'clip-field', visuallyHiddenLabel = false, preserveEditedDraft = false, onCommit, onDraftChange = undefined }) {
	const [draft, setDraft] = useState(String(value ?? ''));
	const [error, setError] = useState(false);
	const editRevision = useRef(0);
	const editedDraft = useRef(false);
	const blurCommitGuard = useRef(createDraftBlurCommitGuard()).current;
	const draftOwner = useRef({ name, focused: false, dirty: false });
	const fieldOwner = useRef(null);
	useEffect(() => observeNativeDraftSelection(fieldOwner.current?.querySelector('input, textarea') ?? null,
		disabled || readOnly ? undefined : onDraftChange), [disabled, readOnly, multiline, onDraftChange]);
	useEffect(() => {
		editRevision.current++;
		const owner = draftOwner.current;
		if (owner.name === name && (owner.focused && owner.dirty || preserveEditedDraft && editedDraft.current)) return;
		owner.name = name;
		owner.dirty = false;
		editedDraft.current = false;
		setDraft(String(value ?? ''));
		setError(false);
	}, [name, value, preserveEditedDraft]);
	const commit = () => {
		draftOwner.current.focused = false;
		draftOwner.current.dirty = false;
		if (disabled || readOnly || !draftBlurShouldCommit(blurCommitGuard)) return;
		editedDraft.current = false;
		const revision = editRevision.current;
		const resolve = (accepted) => {
			if (editRevision.current === revision) setError(accepted === false);
		};
		try {
			const outcome = onCommit(name, draft);
			if (outcome && typeof outcome.then === 'function') {
				void Promise.resolve(outcome).then(resolve, () => resolve(false));
			} else resolve(outcome);
		} catch {
			resolve(false);
		}
	};
	const hook = { [`data-${hookName}`]: name };
	const Input = type === 'number' ? BoundedTextInput : TextInput;
	return (
		<label ref={fieldOwner} className="audio-editor-field" {...hook} onKeyDown={(event) => {
			if (disabled || readOnly || event.nativeEvent?.isComposing) return;
			if ((event.key === 'a' || event.key === 'A') && (event.ctrlKey || event.metaKey)
				&& !(event.ctrlKey && event.metaKey) && !event.altKey && !event.shiftKey && !event.defaultPrevented) {
				// Reserve replacement intent before an asynchronous default can collapse the native selection.
				onDraftChange?.();
			}
			if (event.key === 'Enter' && (!multiline || multilineCommitOnEnter && !event.shiftKey)) {
				event.preventDefault();
				event.stopPropagation();
				event.target.blur();
			} else if (event.key === 'Escape') {
				cancelDraftEditOnEscape(blurCommitGuard, { currentTarget: event.target,
					preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() }, () => {
					draftOwner.current.dirty = false;
					editRevision.current++;
					editedDraft.current = false;
					setDraft(String(value ?? ''));
					setError(false);
				});
			}
		}}>
			<EditorControlLabel className={visuallyHiddenLabel ? 'kw-audio-editor-sr-only' : undefined}>{label}</EditorControlLabel>
			<Input
				min={min}
				max={max}
				step={step}
				value={draft}
				type={type}
				multiline={multiline}
				disabled={disabled || readOnly}
				error={error}
				onFocus={() => { draftOwner.current.focused = true; }}
				onChange={(next) => {
					if (disabled || readOnly) return;
					onDraftChange?.();
					editRevision.current++;
					editedDraft.current = true;
					draftOwner.current.dirty = next !== String(value ?? '');
					setDraft(next);
					setError(false);
				}}
				onBlur={commit}
				width="100%"
			/>
		</label>
	);
}

export function LabeledDropdown({ label, options, value, onChange, disabled, hook, showSeparators = false }) {
	const wrapperRef = useRef(null);
	const availableOptions = options.filter((option) => !option.disabled);
	const dataHook = dropdownDataHook(hook);
	const handleChange = (next) => {
		if (!availableOptions.some((option) => option.value === next)) return;
		onChange(next);
	};
	useEffect(() => {
		const trigger = wrapperRef.current?.querySelector('.dropdown__trigger');
		trigger?.setAttribute('aria-label', `${label}: ${trigger.querySelector('.dropdown__text')?.textContent || ''}`);
	}, [label, value, options]);
	return (
		<div ref={wrapperRef} className="audio-editor-field" role="group" aria-label={label} {...dataHook}>
			<EditorControlLabel>{label}</EditorControlLabel>
			<Dropdown options={showSeparators ? options : availableOptions} value={value} onChange={handleChange} disabled={disabled} width="100%" />
		</div>
	);
}

export function DesignCheckbox({ label, checked, disabled, onChange }) {
	return <PreferenceCheckbox label={label} checked={checked} disabled={disabled} onChange={onChange} />;
}

export function ActionHook({ hook, children }) {
	return <span data-clip-action={hook}>{children}</span>;
}

export { SteppedSlider } from './SteppedSlider.tsx';

function dropdownDataHook(hook) {
	if (['output', 'mode', 'range', 'format', 'codecMode', 'bitDepth', 'quality', 'bitRateMode', 'vbrMode', 'sampleRate', 'channelMapping', 'dither', 'loudnessNormalization', 'embeddedChapterTrack', 'chapterLabelTrack'].includes(hook)) {
		return { 'data-export-field': hook };
	}
	if (hook === 'clip-pitch-unit') return { 'data-clip-pitch-unit': '' };
	if (hook === 'effect-type') return { 'data-effect-type': '' };
	if (hook === 'audacity-effect-type') return { 'data-audacity-effect-type': '' };
	if (hook === 'video-effect-picker') return { 'data-video-effect-picker': '' };
	if (hook === 'audacity-control-track') return { 'data-audacity-control-track': '' };
	if (hook?.startsWith('effect-param-')) return { 'data-effect-param': hook.slice('effect-param-'.length) };
	if (hook === 'effect-context-controlTrackId') return { 'data-effect-context': 'controlTrackId' };
	return hook ? { 'data-effect-field': hook } : {};
}
