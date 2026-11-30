/* SPDX-License-Identifier: AGPL-3.0-only */

import { useMemo } from 'react';
import { Dropdown } from '@soundscaper/design-system/Dropdown';
import type { MidiNote } from '../../midi-model.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

interface Props {
	readonly notes: readonly MidiNote[];
	readonly activeNote: MidiNote | undefined;
	readonly sampleRate: number;
	readonly copy: Readonly<{ selectedNote: string; noSelection: string; noteOption: string }>;
	readonly select: (id: string) => void;
}

export function MidiNotePicker({ notes, activeNote, sampleRate, copy, select }: Props) {
	const options = useMemo(() => [{ value: '', label: copy.noSelection }, ...notes.map(note => ({
		value: note.id,
		label: copy.noteOption.replace('{pitch}', String(note.pitch)).replace('{time}', (note.startFrame / sampleRate).toFixed(3)),
	}))], [copy.noSelection, copy.noteOption, notes, sampleRate]);
	return <label><EditorControlLabel>{copy.selectedNote}</EditorControlLabel>
		<Dropdown ariaLabel={copy.selectedNote} options={options} value={activeNote?.id ?? ''} onChange={select} width="140px" />
	</label>;
}
