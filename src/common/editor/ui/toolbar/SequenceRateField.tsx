/* SPDX-License-Identifier: AGPL-3.0-only */

import React, { useId, useMemo, useState } from 'react';
import { admitsNestedSequenceRate } from '../../nested-sequence-rate.ts';
import { normalizeSourceFrameRate, type SequenceRationalRate } from '../../sequence-timecode.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

const RATE_PRESETS = Object.freeze([
	{ id: '24000/1001', label: '23.976', rate: { num: 24_000, den: 1_001 } },
	{ id: '24/1', label: '24', rate: { num: 24, den: 1 } },
	{ id: '25/1', label: '25', rate: { num: 25, den: 1 } },
	{ id: '30000/1001', label: '29.97', rate: { num: 30_000, den: 1_001 } },
	{ id: '30/1', label: '30', rate: { num: 30, den: 1 } },
	{ id: '48/1', label: '48', rate: { num: 48, den: 1 } },
	{ id: '50/1', label: '50', rate: { num: 50, den: 1 } },
	{ id: '60000/1001', label: '59.94', rate: { num: 60_000, den: 1_001 } },
	{ id: '60/1', label: '60', rate: { num: 60, den: 1 } },
]);

type Rate = SequenceRationalRate;

interface SequenceRateFieldProps {
	readonly rate: Rate;
	readonly sequenceId: string;
	readonly placements?: Parameters<typeof admitsNestedSequenceRate>[0];
	readonly disabled: boolean;
	readonly copy: Readonly<Record<'sequenceRate' | 'sequenceCustomRate' | 'sequenceRateInvalid'
		| 'sequenceRateNestedIncompatible' | 'apply' | 'cancel', string>>;
	onCommit(rate: Rate): void;
}

export default function SequenceRateField({
	rate, sequenceId, placements, disabled, copy, onCommit,
}: SequenceRateFieldProps): React.ReactElement {
	const rateId = `${rate.num}/${rate.den}`;
	const [draft, setDraft] = useState<string | null>(null);
	const messageId = useId();
	const incompatible = useMemo(() => new Set(RATE_PRESETS.filter(({ rate: next }) => (
		placements && !admitsNestedSequenceRate(placements, sequenceId, rate, next)
	)).map(({ id }) => id)), [placements, rate, sequenceId]);
	const custom = draft === null ? null : parseRate(draft);
	const error = draft === null ? null : !custom ? copy.sequenceRateInvalid
		: placements && !admitsNestedSequenceRate(placements, sequenceId, rate, custom)
			? copy.sequenceRateNestedIncompatible : null;

	const commit = (next: Rate) => {
		setDraft(null);
		if (rate.num !== next.num || rate.den !== next.den) onCommit(next);
	};
	return <>
		<label>
			<EditorControlLabel>{copy.sequenceRate}</EditorControlLabel>
			<select
				value={draft === null ? rateId : 'custom'}
				data-sequence-rate={rateId}
				disabled={disabled}
				aria-describedby={draft === null && incompatible.size ? messageId : undefined}
				onChange={({ currentTarget }) => {
					if (currentTarget.value === 'custom') {
						setDraft(rateId);
						return;
					}
					const preset = RATE_PRESETS.find(({ id }) => id === currentTarget.value);
					if (preset && !incompatible.has(preset.id)) commit(preset.rate);
					else setDraft(null);
				}}
			>
				{!RATE_PRESETS.some(({ id }) => id === rateId) && <option value={rateId}>{rateId}</option>}
				{RATE_PRESETS.map(({ id, label }) => (
					<option key={id} value={id} disabled={incompatible.has(id)}>{label}</option>
				))}
				<option value="custom">{copy.sequenceCustomRate}</option>
			</select>
		</label>
		{draft === null && incompatible.size > 0 && <p id={messageId}>{copy.sequenceRateNestedIncompatible}</p>}
		{draft !== null && <div>
			<label>
				<EditorControlLabel>{copy.sequenceCustomRate}</EditorControlLabel>
				<input type="text" value={draft} disabled={disabled}
					aria-describedby={error ? messageId : undefined} aria-invalid={Boolean(error)}
					onChange={({ currentTarget }) => setDraft(currentTarget.value)}
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
						event.preventDefault();
						event.stopPropagation();
						if (event.key === 'Escape') setDraft(null);
						else if (!disabled && custom && !error) commit(custom);
					}}
				/>
			</label>
			{error && <p id={messageId}>{error}</p>}
			<button type="button" disabled={disabled || !custom || Boolean(error)}
				onClick={() => { if (custom && !error) commit(custom); }}>{copy.apply}</button>
			<button type="button" onClick={() => setDraft(null)}>{copy.cancel}</button>
		</div>}
	</>;
}

function parseRate(value: string): Rate | null {
	const match = /^(\d{1,16})(?:\s*\/\s*(\d{1,16}))?$/u.exec(value.trim());
	if (!match) return null;
	try {
		return normalizeSourceFrameRate({ num: Number(match[1]), den: Number(match[2] ?? 1) });
	} catch {
		return null;
	}
}
