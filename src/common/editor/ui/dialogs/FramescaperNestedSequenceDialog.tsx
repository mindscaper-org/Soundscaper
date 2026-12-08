/* SPDX-License-Identifier: AGPL-3.0-only */

import React, { useId, useMemo, useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import { DialogFooter } from '@soundscaper/design-system/Footer';
import AudioEditorDialogShell from '../AudioEditorDialogShell.tsx';
import EditorControlLabel from '../EditorControlLabel.tsx';
import {
	createNestedSequenceEdit, nestedSequenceFrameAtPlayhead, NESTED_SEQUENCE_OPERATION_COPY,
	readFramescaperNestedSequenceOptions, type FramescaperNestedSequenceMenuCommand,
	type NestedSequenceOccurrence, type NestedSequenceOperation, type NestedSequenceOptions,
} from '../framescaper-nested-sequence-menu.ts';
import { formatLocalizedTemplate, formatResizeLabel, type AccessibleTemplateCopy } from '../localization-template.ts';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';
import { useOwnedDialogOperation } from '../useOwnedDialogOperation.ts';
import type { AudioEditorWorkspaceRunner } from '../workspace/audio-editor-workspace-runner.ts';

interface DialogProps {
	readonly request: Readonly<{ operation: NestedSequenceOperation; playhead: number; projectSession: string }>;
	readonly project: unknown;
	readonly blocked: boolean;
	readonly copy: Record<string, string> & AccessibleTemplateCopy;
	readonly locale: string;
	readonly controller: Readonly<{ actions: { sequences: SequenceActions } }>;
	readonly run: AudioEditorWorkspaceRunner;
	onClose(): void;
}

interface SequenceActions {
	addNested(value: Extract<FramescaperNestedSequenceMenuCommand, { type: 'subsequence/add' }>['subsequence']): unknown;
	updateNested(id: string, value: Readonly<{ sequenceStartFrame: number }>): unknown;
	removeNested(id: string): unknown;
	deleteSequence(id: string): unknown;
}

export default function FramescaperNestedSequenceDialog(props: DialogProps) {
	const { request, project, controller } = props;
	const options = useMemo(() => readFramescaperNestedSequenceOptions(project), [project]);
	const projectId = project && typeof project === 'object' && 'id' in project ? project.id : null;
	const session = editorProjectEditSessionKey(controller, projectId);
	if (!options || request.projectSession !== session) return null;
	return <NestedSequenceDialogForm {...props} options={options} />;
}

function NestedSequenceDialogForm({
	request, options, blocked, copy, locale, controller, run, onClose,
}: DialogProps & { readonly options: NestedSequenceOptions }) {
	const { operation, playhead, projectSession } = request;
	const parentFrame = nestedSequenceFrameAtPlayhead(options, playhead);
	const durationDefault = Math.ceil(options.primary.rate.num / options.primary.rate.den);
	const targets = useMemo(() => {
		switch (operation) {
			case 'add': return options.sources.map(({ id, name }) => ({ id, label: name }));
			case 'delete': return options.deletable.map(({ id, name }) => ({ id, label: name }));
			default: return options.occurrences.map((item) => ({
				id: item.id, label: occurrenceLabel(copy.nestedSequenceOccurrenceLabel, item),
			}));
		}
	}, [copy.nestedSequenceOccurrenceLabel, operation, options]);
	const [targetId, setTargetId] = useState(() => {
		if (targets.length === 1) return targets[0]!.id;
		if (operation === 'update' || operation === 'remove') {
			const underPlayhead = options.occurrences.filter(({ parent, start, length }) => (
				parent.id === options.primary.id && start <= parentFrame && parentFrame < start + length
			));
			if (underPlayhead.length === 1) return underPlayhead[0]!.id;
		}
		return '';
	});
	const [position, setPosition] = useState<string | null>(null);
	const [duration, setDuration] = useState(String(durationDefault));
	const selected = targets.find(({ id }) => id === targetId);
	const start = operation === 'add' ? parentFrame : options.occurrences.find(({ id }) => id === targetId)?.start;
	const startText = position ?? (start === undefined ? '' : String(start));
	const edit = createNestedSequenceEdit(options, operation, targetId, startText, duration);
	const alignment = edit?.alignedDuration;
	const displaySeconds = (frames: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 3 })
		.format(frames * options.primary.rate.den / options.primary.rate.num);
	const isPlacementOperation = operation === 'remove' || operation === 'update';
	const title = copy[NESTED_SEQUENCE_OPERATION_COPY[operation]];
	const formId = useId();
	const state = useOwnedDialogOperation({ run, blocked, owner: projectSession });
	const close = () => { state.reset(); onClose(); };
	return <AudioEditorDialogShell
		title={title}
		className="audio-editor-nested-sequence-dialog"
		resizeLabel={formatResizeLabel(copy, title)}
		initialFocus="select"
		onClose={close}
		footer={<DialogFooter className="audio-editor-dialog-footer" rightContent={<>
			<Button variant="secondary" onClick={close}>{copy.cancel}</Button>
			<Button type="submit" form={formId} variant="primary" disabled={!edit || state.disabled}>{title}</Button>
		</>} />}
	>
		<form id={formId} onSubmit={(event) => {
			event.preventDefault();
			if (edit) state.perform(operation, () => executeEdit(controller.actions.sequences, edit.command), { onSuccess: onClose });
		}}>
			<label>
				<EditorControlLabel>{isPlacementOperation ? copy.nestedSequenceOccurrence : copy.nestedSequenceSource}</EditorControlLabel>
				<select value={selected?.id ?? ''} required disabled={state.disabled} onChange={({ currentTarget }) => {
					setTargetId(currentTarget.value);
					setPosition(null);
				}}>
					<option value="" disabled>{copy.nestedSequenceChoose}</option>
					{uniqueLabels(targets).map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
				</select>
			</label>
			{(operation === 'add' || operation === 'update') && <label>
				<EditorControlLabel>{copy.nestedSequenceStartFrame}</EditorControlLabel>
				<input type="number" min={0} step={1} required value={startText} disabled={state.disabled}
					onChange={({ currentTarget }) => setPosition(currentTarget.value)} />
			</label>}
			{operation === 'add' && <label>
				<EditorControlLabel>{copy.nestedSequenceDurationFrames}</EditorControlLabel>
				<input type="number" min={1} step={1} required value={duration} disabled={state.disabled}
					onChange={({ currentTarget }) => setDuration(currentTarget.value)} />
			</label>}
			{alignment !== undefined && alignment !== Number(duration) && <p role="status">{formatLocalizedTemplate(
				copy.nestedSequenceAlignedDuration, { frames: alignment, seconds: displaySeconds(alignment) },
			)}</p>}
		</form>
	</AudioEditorDialogShell>;
}

function occurrenceLabel(template: string, item: NestedSequenceOccurrence): string {
	return formatLocalizedTemplate(template, {
		source: item.source.name, parent: item.parent.name, start: item.start, end: item.start + item.length - 1,
	});
}

function uniqueLabels(targets: readonly { id: string; label: string }[]) {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const { label } of targets) {
		if (seen.has(label)) duplicates.add(label);
		seen.add(label);
	}
	return targets.map(({ id, label }) => ({ id, label: duplicates.has(label) ? `${label} (${id})` : label }));
}

function executeEdit(actions: SequenceActions, command: FramescaperNestedSequenceMenuCommand): unknown {
	switch (command.type) {
		case 'sequence/delete': return actions.deleteSequence(command.sequenceId);
		case 'subsequence/add': return actions.addNested(command.subsequence);
		case 'subsequence/update': return actions.updateNested(command.subsequenceId, command.changes);
		case 'subsequence/remove': return actions.removeNested(command.subsequenceId);
	}
}
