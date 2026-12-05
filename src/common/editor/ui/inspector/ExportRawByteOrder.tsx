/* SPDX-License-Identifier: AGPL-3.0-only */

import { LabeledDropdown } from './inspector-controls.jsx';

export function ExportRawByteOrder({ copy, disabled, sampleFormat, value, onChange }: Readonly<{
	copy: Readonly<Record<string, string>>;
	disabled: boolean;
	sampleFormat: string;
	value?: string;
	onChange(value: string): void;
}>) {
	if (!/^(?:int(?:16|24|32)|float(?:32|64))$/u.test(sampleFormat)) return null;
	return <LabeledDropdown label={copy.rawPcmByteOrder} hook="byteOrder" value={value ?? 'little'}
		disabled={disabled} onChange={onChange} options={[
			{ value: 'little', label: copy.rawPcmLittleEndian }, { value: 'big', label: copy.rawPcmBigEndian },
		]} />;
}
