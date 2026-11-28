/* SPDX-License-Identifier: AGPL-3.0-only */

import { memo, useState, type ReactElement } from 'react';

import { EDIT_COMMAND_COPY_BY_LOCALE } from '../../common/i18n/edit-command-copy.js';
import type { TracktionClipView } from '../tracktion-project-contract.ts';

interface ClipLabel {
	readonly id: string;
	readonly text: string;
	row?: ReactElement;
	option?: ReactElement;
}

interface PlainClipLabel extends ClipLabel {
	readonly visibleText: string;
}

interface ClipDisplay {
	readonly labels: readonly ClipLabel[];
	options?: readonly ReactElement[];
}

interface ClipRowLayout {
	readonly trackId: string;
	readonly clips: readonly TracktionClipView[];
	readonly rows: readonly ReactElement[];
	readonly keys: ReadonlyMap<string, string>;
	readonly nextKey: number;
}

const clipLabel = EDIT_COMMAND_COPY_BY_LOCALE.en.tracktionClip;
const plainLabels = new WeakMap<TracktionClipView, PlainClipLabel>();
const displays = new WeakMap<readonly TracktionClipView[], ClipDisplay>();

function getPlainLabel(clip: TracktionClipView): PlainClipLabel {
	const previous = plainLabels.get(clip);
	if (previous) return previous;
	const text = `${clip.name} (${clip.start}–${clip.end})`;
	const label = { id: clip.id, text, visibleText: text.replace(/[\t\n\f\r ]+/gu, ' ').trim() };
	plainLabels.set(clip, label);
	return label;
}

function getDisplay(clips: readonly TracktionClipView[]): ClipDisplay {
	const previous = displays.get(clips);
	if (previous) return previous;
	const counts = new Map<string, number>();
	let repeated = false;
	const plain = clips.map((clip) => {
		const label = getPlainLabel(clip);
		const count = (counts.get(label.visibleText) ?? 0) + 1;
		counts.set(label.visibleText, count);
		if (count === 2) repeated = true;
		return label;
	});
	const occurrences = new Map<string, number>();
	const labels = repeated ? plain.map((label) => {
		const { id, visibleText } = label;
		if (counts.get(visibleText) === 1) return label;
		const index = (occurrences.get(visibleText) ?? 0) + 1;
		occurrences.set(visibleText, index);
		return { id, text: `${visibleText} (${clipLabel} ${index})` };
	}) : plain;
	const display = { labels };
	displays.set(clips, display);
	return display;
}

function layoutClipRows(trackId: string, clips: readonly TracktionClipView[], previous?: ClipRowLayout): ClipRowLayout {
	const keys = new Map<string, string>();
	let nextKey = previous?.nextKey ?? 0;
	// Read-only rows can reuse elements by position on selection. Edits to that
	// track follow clip IDs so unchanged clips retain their elements when moved.
	const rows = getDisplay(clips).labels.map((label, index) => {
		const previousKey = previous?.trackId === trackId ? previous.keys.get(label.id) : previous?.rows[index]?.key;
		const key = previousKey ?? String(nextKey++);
		keys.set(label.id, key);
		return label.row?.key === key ? label.row : (label.row = <li key={key}>{label.text}</li>);
	});
	return { trackId, clips, rows, keys, nextKey };
}

export const TracktionClipRows = memo(function TracktionClipRows({ trackId, clips }: {
	readonly trackId: string;
	readonly clips: readonly TracktionClipView[];
}) {
	const [layout, setLayout] = useState(() => layoutClipRows(trackId, clips));
	if (trackId !== layout.trackId || clips !== layout.clips) setLayout(layoutClipRows(trackId, clips, layout));
	return layout.rows;
});

export function renderTracktionClipOptions(clips: readonly TracktionClipView[]): readonly ReactElement[] {
	const display = getDisplay(clips);
	return display.options ??= display.labels.map((label) => label.option ??= <option key={label.id} value={label.id}>{label.text}</option>);
}
