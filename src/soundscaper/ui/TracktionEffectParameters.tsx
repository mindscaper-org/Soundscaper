/* SPDX-License-Identifier: AGPL-3.0-only */

import { useState } from 'react';
import { Button } from '@soundscaper/design-system/Button';
import NativePluginParameterRow from '../../common/editor/ui/dialogs/NativePluginParameterRow.tsx';
import type { TracktionEffectParameter, TracktionEffectParameterChange } from '../tracktion-effect-contract.ts';

export default function TracktionEffectParameters({ parameters, disabled, title, empty, applyLabel, onApply }: Readonly<{
	parameters: readonly TracktionEffectParameter[];
	disabled: boolean;
	title: string;
	empty: string;
	applyLabel: string;
	onApply(changes: readonly TracktionEffectParameterChange[]): void;
}>) {
	const [changes, setChanges] = useState<ReadonlyMap<number, number>>(() => new Map());
	if (!parameters.length) return <p role="status">{empty}</p>;
	return <>
		<fieldset data-native-plugin-parameter-controls disabled={disabled}>
			<legend>{title}</legend>
			{parameters.map(parameter => <NativePluginParameterRow key={parameter.id} parameter={parameter}
				value={changes.get(parameter.index) ?? parameter.value} disabled={disabled} onUpdate={({ index }, value) => {
					setChanges(previous => {
						const next = new Map(previous);
						if (value === parameter.value) next.delete(index);
						else next.set(index, value);
						return next;
					});
				}} />)}
		</fieldset>
		<Button variant="primary" disabled={disabled || !changes.size} onClick={() => onApply(
			parameters.flatMap(({ index }) => changes.has(index) ? [{ index, value: changes.get(index)! }] : []),
		)}>{applyLabel}</Button>
	</>;
}
