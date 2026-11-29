/* SPDX-License-Identifier: AGPL-3.0-only */

export interface NativePluginParameterDescriptor {
	readonly index: number;
	readonly id: string;
	readonly name: string;
	readonly label: string;
	readonly defaultValue: number;
	readonly minimumValue: number;
	readonly maximumValue: number;
	readonly flags: number;
}

export function readNativePluginParameterIndex(value: unknown): number {
	if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 4_095) {
		throw new RangeError('The native plug-in parameter index is invalid.');
	}
	return Number(value);
}

export function readNativePluginParameterValue(value: unknown): number {
	if (!Number.isFinite(value) || Number(value) < 0 || Number(value) > 1) {
		throw new RangeError('A normalized native plug-in parameter value is required.');
	}
	return Number(value);
}

export function readNativePluginParameterDescriptors(value: unknown): readonly Readonly<NativePluginParameterDescriptor>[] | null {
	if (!Array.isArray(value) || value.length > 4_096) return null;
	const ids = new Set<string>();
	const parameters: NativePluginParameterDescriptor[] = [];
	for (let index = 0; index < value.length; index += 1) {
		const parameter = record(value[index]);
		if (parameter.index !== index || !pluginParameterText(parameter.id, false)
			|| !pluginParameterText(parameter.name, false) || !pluginParameterText(parameter.label, true)
			|| !Number.isSafeInteger(parameter.flags) || Number(parameter.flags) < 0
			|| Number(parameter.flags) > 15 || ids.has(parameter.id)) return null;
		let minimumValue: number;
		let defaultValue: number;
		let maximumValue: number;
		try {
			minimumValue = readNativePluginParameterValue(parameter.minimumValue);
			defaultValue = readNativePluginParameterValue(parameter.defaultValue);
			maximumValue = readNativePluginParameterValue(parameter.maximumValue);
		} catch { return null; }
		if (minimumValue > defaultValue || defaultValue > maximumValue) return null;
		ids.add(parameter.id);
		parameters.push(Object.freeze({
			index, id: parameter.id, name: parameter.name, label: parameter.label,
			defaultValue, minimumValue, maximumValue, flags: Number(parameter.flags),
		}));
	}
	return Object.freeze(parameters);
}

function pluginParameterText(value: unknown, allowEmpty: boolean): value is string {
	return typeof value === 'string' && (allowEmpty || value.length > 0)
		&& value.length <= 512 && !value.includes('\0');
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown> : {};
}
