/* SPDX-License-Identifier: AGPL-3.0-only */
import { EditorInput } from '../EditorNativeControls.tsx';
import type { MotionColor } from '../../motion-property.ts';
import { parseMotionNumberInput } from './motion-exact-input.ts';
import { decodeMotionChannel, encodeMotionChannel } from '../../motion-surface.ts';
export type MotionAppearanceCopy = Readonly<Record<string, string>>;
export function MotionAppearanceNumber({ label, value, onChange, min, max }: Readonly<{ label: string | undefined; value: string; onChange: (value: string) => void; min?: number; max?: number }>) {
	return <label>{label}<EditorInput type="number" step="any" value={value} min={min} max={max} onChange={event => onChange(event.currentTarget.value)} /></label>;
}
export type MotionAppearanceColorDraft = readonly [number, number, number, string];
export const motionAppearanceColorDraft = ([r, g, b, alpha]: MotionColor): MotionAppearanceColorDraft => [r, g, b, String(alpha)];
export const parseMotionAppearanceColor = ([r, g, b, alpha]: MotionAppearanceColorDraft): MotionColor => [r, g, b, parseMotionNumberInput(alpha)];
export function MotionAppearanceColor({ copy, value, onChange }: Readonly<{ copy: MotionAppearanceCopy; value: MotionAppearanceColorDraft; onChange: (value: MotionAppearanceColorDraft) => void }>) {
	const hex = `#${[value[0], value[1], value[2]].map(number => Math.round(255 * encodeMotionChannel(number, 'srgb')).toString(16).padStart(2, '0')).join('')}`;
	return <>
		<label>{copy.motionscaperColor}<EditorInput type="color" value={hex} onChange={event => { const next = event.currentTarget.value; const channel = (offset: number) => decodeMotionChannel(Number.parseInt(next.slice(offset, offset + 2), 16) / 255, 'srgb'); onChange([channel(1), channel(3), channel(5), value[3]]); }} /></label>
		<label>{copy.motionscaperColorAlpha}<EditorInput type="number" min={0} max={1} step="0.01" value={value[3]} onChange={event => onChange([value[0], value[1], value[2], event.currentTarget.value])} /></label>
	</>;
}
