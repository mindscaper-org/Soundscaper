/* SPDX-License-Identifier: AGPL-3.0-only */

import { memo } from 'react';
import type { NativePluginParameterDescriptor } from '../../native-plugin-parameters.ts';
import EditorControlLabel from '../EditorControlLabel.tsx';

const BOOLEAN_PARAMETER_FLAG = 1;

export default memo(function NativePluginParameterRow({ parameter, value, disabled, onUpdate }: Readonly<{
	parameter: NativePluginParameterDescriptor; value: number; disabled: boolean;
	onUpdate(parameter: NativePluginParameterDescriptor, next: number): void;
}>) {
	const isBoolean = (parameter.flags & BOOLEAN_PARAMETER_FLAG) !== 0;
	return <label key={parameter.id}>
		<EditorControlLabel>{parameter.name}</EditorControlLabel>
		{isBoolean ? <input
			data-native-plugin-parameter={parameter.id}
			type="checkbox"
			checked={value >= (parameter.minimumValue + parameter.maximumValue) / 2}
			disabled={disabled}
			onChange={(event) => { onUpdate(parameter, event.currentTarget.checked
				? parameter.maximumValue : parameter.minimumValue); }}
		/> : <input
			data-native-plugin-parameter={parameter.id}
			type="range"
			min={parameter.minimumValue}
			max={parameter.maximumValue}
			step="any"
			value={value}
			aria-valuetext={formatValue(value)}
			disabled={disabled}
			onChange={(event) => { onUpdate(parameter, Number(event.currentTarget.value)); }}
			onDoubleClick={(event) => {
				event.preventDefault();
				event.stopPropagation();
				onUpdate(parameter, parameter.defaultValue);
			}}
		/>}
		{!isBoolean && <output>{formatValue(value)}</output>}
	</label>;
});

function formatValue(value: number): string {
	return `${(value * 100).toFixed(1).replace(/\.0$/u, '')}%`;
}
