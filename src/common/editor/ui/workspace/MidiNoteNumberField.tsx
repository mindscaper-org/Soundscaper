/* SPDX-License-Identifier: AGPL-3.0-only */

import { useEffect, useRef, useState } from 'react';
import { NumberStepper } from '@soundscaper/design-system/NumberStepper';
import { retainDraftBlurBeforePointerSelection } from '../draft-blur-commit.ts';

interface MidiNoteNumberFieldProps {
	readonly label: string;
	readonly value: number | '';
	readonly min: number;
	readonly max?: number;
	readonly step: number;
	readonly disabled: boolean;
	readonly title?: string;
	readonly normalize?: (value: number) => number;
	readonly onCommit: (value: number) => void;
}

/** Keep an authored number intact while the asynchronous note edit is pending. */
export function MidiNoteNumberField({ label, value, min, max, step, disabled, title, normalize, onCommit }: MidiNoteNumberFieldProps) {
	const field = useRef<HTMLInputElement>(null);
	const wrapper = useRef<HTMLSpanElement>(null);
	const [draft, setDraft] = useState(String(value));
	const focused = useRef(false);
	const cancelled = useRef(false);
	const lastCommit = useRef(value);
	useEffect(() => { lastCommit.current = value; if (!focused.current) setDraft(String(value)); }, [value]);
	useEffect(() => field.current ? retainDraftBlurBeforePointerSelection(field.current, wrapper.current) : undefined, []);
	const commit = (text: string) => {
		const parsed = Number(text);
		if (cancelled.current || !text.trim() || !Number.isFinite(parsed) || parsed < min || (max !== undefined && parsed > max)
			|| (step === 1 && !Number.isInteger(parsed))) { setDraft(String(lastCommit.current)); return; }
		const authored = normalize?.(parsed) ?? parsed;
		if (!Number.isFinite(authored)) { setDraft(String(lastCommit.current)); return; }
		setDraft(String(authored));
		if (authored !== lastCommit.current) { lastCommit.current = authored; onCommit(authored); }
	};
	return <span ref={wrapper} title={title} onFocus={event => {
		if (event.target === field.current) { focused.current = true; cancelled.current = false; }
	}} onBlur={event => {
		if (event.target !== field.current) return;
		focused.current = false;
		commit(draft);
	}} onKeyDownCapture={event => {
		if (event.target !== field.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
		if (event.key !== 'Enter' && event.key !== 'Escape') return;
		event.preventDefault(); event.stopPropagation();
		cancelled.current = event.key === 'Escape';
		field.current?.blur();
	}}>
		<NumberStepper ref={field} spinbutton ariaLabel={label} value={draft} min={min} max={max}
			step={step} disabled={disabled} width={74} onChange={setDraft} onStep={commit} />
	</span>;
}
