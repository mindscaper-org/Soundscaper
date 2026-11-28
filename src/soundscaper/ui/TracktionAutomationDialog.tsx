/* SPDX-License-Identifier: AGPL-3.0-only */

import { useLayoutEffect, useRef, useState } from 'react';

import { PROJECT_COMMAND_COPY_BY_LOCALE } from '../../common/i18n/project-command-copy.js';
import { TRACK_COPY_BY_LOCALE } from '../../common/i18n/track-copy.js';
import { isTracktionAutomationParameter, TRACKTION_AUTOMATION_PAGE_SIZE, TRACKTION_AUTOMATION_RANGES, type TracktionAutomationEdit,
	type TracktionAutomationPage, type TracktionAutomationParameter } from '../tracktion-automation-contract.ts';
import { TracktionEditForm } from './TracktionEditForm.tsx';
import { useTracktionModalDialog } from './useTracktionModalDialog.ts';

const copy = TRACK_COPY_BY_LOCALE.en;
const pageButtonSelector = 'button[name="previousPage"], button[name="nextPage"]';

interface AutomationDialogProps {
	readonly parameter: TracktionAutomationParameter;
	readonly page: TracktionAutomationPage;
	readonly offset: number;
	readonly selectedPointIndex: number | null;
	readonly busy: boolean;
	readonly onPage: (parameter: TracktionAutomationParameter, offset: number) => void;
	readonly onEdit: (edit: TracktionAutomationEdit) => void;
}

export function TracktionAutomationDialog({ track, onDismiss, failure, ...editor }: AutomationDialogProps & {
	readonly track: string;
	readonly failure: string;
	readonly onDismiss: () => void;
}) {
	const dialog = useTracktionModalDialog();
	const focusedField = useRef<string | undefined>(undefined);
	useLayoutEffect(() => {
		if (editor.busy) return;
		const name = focusedField.current;
		focusedField.current = undefined;
		const modal = dialog.current;
		if (!modal || !name) return;
		const { activeElement, body } = modal.ownerDocument;
		if (activeElement !== body && activeElement !== modal) return;
		const controls = modal.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(
			`input[type="number"], select[name="parameter"], ${pageButtonSelector}`,
		);
		const field = Array.from(controls).find((control) => control.name === name);
		const target = field?.matches('button:disabled') ? modal.querySelector<HTMLButtonElement>(`:is(${pageButtonSelector}):enabled`) : field;
		target?.focus({ preventScroll: true });
	}, [dialog, editor.busy, editor.page]);

	function rememberFocus(control: HTMLSelectElement | HTMLButtonElement): void {
		focusedField.current = control === control.ownerDocument.activeElement ? control.name : undefined;
	}

	function turnPage(control: HTMLButtonElement, offset: number): void {
		if (editor.busy) return;
		rememberFocus(control);
		editor.onPage(editor.parameter, offset);
	}

	function editPoint(edit: TracktionAutomationEdit): void {
		if (editor.busy) return;
		if (edit.kind === 'setAutomationPoint') focusedField.current = dialog.current?.querySelector<HTMLInputElement>('input:focus')?.name;
		editor.onEdit(edit);
	}

	return <dialog ref={dialog} aria-label={copy.tracktionAutomation} onCancel={(event) => {
		event.preventDefault();
		if (!editor.busy) onDismiss();
	}}>
		<h2>{copy.tracktionAutomation}</h2>
		<fieldset disabled={editor.busy}>
			<legend>{track}</legend>
			<p><label>{copy.tracktionAutomationParameter} <select name="parameter" value={editor.parameter} onChange={(event) => {
				const control = event.currentTarget;
				if (editor.busy || !isTracktionAutomationParameter(control.value)) return;
				rememberFocus(control);
				editor.onPage(control.value, 0);
			}}>
				<option value="gainDb">{copy.gain} (dB)</option>
				<option value="pan">{copy.pan}</option>
			</select></label></p>
			<AutomationPointEditor key={`${editor.page.revision}:${editor.parameter}:${editor.offset}`} {...editor} onPage={turnPage} onEdit={editPoint} />
		</fieldset>
		{failure && <p role="alert">{failure}</p>}
		<button type="button" disabled={editor.busy} onClick={onDismiss}>{PROJECT_COMMAND_COPY_BY_LOCALE.en.close}</button>
	</dialog>;
}

function AutomationPointEditor({ parameter, page, offset, selectedPointIndex, onPage, onEdit }: Omit<AutomationDialogProps, 'onPage'> & {
	readonly onPage: (control: HTMLButtonElement, offset: number) => void;
}) {
	const [selection, setSelection] = useState(() => {
		const selected = selectedPointIndex === null ? -1 : selectedPointIndex - offset;
		return page.points[selected] ? String(selected) : 'new';
	});
	const point = page.points[Number(selection)];
	const index = point ? offset + Number(selection) : null;
	const [min, max] = TRACKTION_AUTOMATION_RANGES[parameter];
	const { nextOffset } = page;

	function apply(fields: FormData): void {
		onEdit({ kind: 'setAutomationPoint', parameter, index, frame: Number(fields.get('frame')),
			value: Number(fields.get('value')), curve: Number(fields.get('curve')) });
	}

	return <>
		<p><label>{copy.tracktionAutomationPoint} <select value={selection} onChange={(event) => setSelection(event.currentTarget.value)}>
			<option value="new">{copy.tracktionNewAutomationPoint}</option>
			{page.points.map((entry, index) => <option key={index} value={index}>{entry.frame} · {entry.value.toFixed(3)}</option>)}
		</select></label></p>
		{(offset > 0 || nextOffset !== null) && <p>
			<button type="button" name="previousPage" disabled={offset === 0}
				onClick={(event) => onPage(event.currentTarget, Math.max(0, offset - TRACKTION_AUTOMATION_PAGE_SIZE))}>{copy.tracktionPreviousAutomationPage}</button>{' '}
			<button type="button" name="nextPage" disabled={nextOffset === null} onClick={(event) => {
				if (nextOffset !== null) onPage(event.currentTarget, nextOffset);
			}}>{copy.tracktionNextAutomationPage}</button>
		</p>}
		<TracktionEditForm key={selection} onApply={apply}>
			<p><label>{copy.tracktionAutomationFrame} <input name="frame" type="number" min="0" step="1" required defaultValue={point?.frame ?? 0} /></label></p>
			<p><label>{copy.tracktionAutomationValue} <input name="value" type="number" min={min} max={max} step="any" required defaultValue={point?.value ?? 0} /></label></p>
			<p><label>{copy.tracktionAutomationCurve} <input name="curve" type="number" min="-1" max="1" step="any" required defaultValue={point?.curve ?? 0} /></label></p>
			<button type="submit">{index === null ? copy.tracktionAddAutomationPoint : copy.tracktionUpdateAutomationPoint}</button>{' '}
			{index !== null && <button type="button" onClick={() => onEdit({ kind: 'removeAutomationPoint', parameter, index })}>{copy.tracktionRemoveAutomationPoint}</button>}{' '}
			{page.points.length > 0 && <button type="button" onClick={() => onEdit({ kind: 'clearAutomation', parameter })}>{copy.tracktionClearAutomation}</button>}
		</TracktionEditForm>
	</>;
}
