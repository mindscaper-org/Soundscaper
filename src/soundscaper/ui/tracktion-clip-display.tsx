/* SPDX-License-Identifier: AGPL-3.0-only */

import { memo, useState, type ReactElement } from 'react';

import { EDIT_COMMAND_COPY_BY_LOCALE } from '../../common/i18n/edit-command-copy.js';
import type { TracktionClipView } from '../tracktion-project-contract.ts';

interface ClipLabel {
	readonly id: string;
	readonly text: string;
	readonly frameRange: string;
	readonly frameOffset: number;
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
	const name = clip.name;
	const frameRange = `(${clip.start}–${clip.end})`;
	const text = `${name} ${frameRange}`;
	const label = { id: clip.id, text, frameRange, frameOffset: name.length + 1, visibleText: text.replace(/[\t\n\f\r ]+/gu, ' ').trim() };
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
		const { id, frameRange, visibleText } = label;
		if (counts.get(visibleText) === 1) return label;
		const index = (occurrences.get(visibleText) ?? 0) + 1;
		occurrences.set(visibleText, index);
		return { id, text: `${visibleText} (${clipLabel} ${index})`, frameRange, frameOffset: visibleText.length - frameRange.length };
	}) : plain;
	const display = { labels };
	displays.set(clips, display);
	return display;
}

function renderClipRow(key: string, { text, frameRange, frameOffset }: ClipLabel): ReactElement {
	return <li key={key}>
		{text.slice(0, frameOffset)}<bdi dir="ltr">{frameRange}</bdi>{text.slice(frameOffset + frameRange.length)}
	</li>;
}

function renderClipOption({ id, text, frameRange, frameOffset }: ClipLabel): ReactElement {
	// Native options need text isolation since they cannot contain the list's <bdi> element.
	const presentation = `${text.slice(0, frameOffset)}\u2066${frameRange}\u2069${text.slice(frameOffset + frameRange.length)}`;
	return <option key={id} value={id} label={presentation} aria-label={text}>{text}</option>;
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
		return label.row?.key === key ? label.row : (label.row = renderClipRow(key, label));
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
	return display.options ??= display.labels.map((label) => label.option ??= renderClipOption(label));
}
