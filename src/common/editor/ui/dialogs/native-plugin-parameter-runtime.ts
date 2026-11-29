/* SPDX-License-Identifier: AGPL-3.0-only */

/** Strict parameter RPC adapter loaded only with the menu-opened plug-in controls. */

import { requestNativePluginRuntimeControl } from '../../native-plugin-realtime-node.js';
import { NATIVE_PLUGIN_CONTROL } from '../../native-plugin-realtime-contract.ts';
import { readNativePluginParameterDescriptors, readNativePluginParameterIndex, readNativePluginParameterValue,
	type NativePluginParameterDescriptor } from '../../native-plugin-parameters.ts';

export interface NativePluginParameterCapabilities {
	readonly parameterCount: number;
	readonly hasVendorUi: boolean;
}

export type { NativePluginParameterDescriptor } from '../../native-plugin-parameters.ts';

export interface NativePluginParameterRuntime {
	capabilities(instanceId: string): Promise<NativePluginParameterCapabilities>;
	describeParameters(instanceId: string): Promise<readonly NativePluginParameterDescriptor[]>;
	readParameter(instanceId: string, index: number): Promise<number>;
	writeParameter(instanceId: string, index: number, value: number): Promise<number>;
}

export async function nativePluginRuntimeCapabilities(
	instanceId: string,
): Promise<Readonly<NativePluginParameterCapabilities>> {
	const answer = record(await requestNativePluginRuntimeControl(
		instanceId, NATIVE_PLUGIN_CONTROL.capabilities,
	));
	if (!Number.isSafeInteger(answer.parameterCount) || Number(answer.parameterCount) < 0
		|| Number(answer.parameterCount) > 4_096 || typeof answer.hasVendorUi !== 'boolean') {
		throw new Error('The native plug-in returned malformed capabilities.');
	}
	return Object.freeze({
		parameterCount: Number(answer.parameterCount), hasVendorUi: answer.hasVendorUi,
	});
}

export async function describeNativePluginRuntimeParameters(
	instanceId: string,
): Promise<readonly Readonly<NativePluginParameterDescriptor>[]> {
	const answer = record(await requestNativePluginRuntimeControl(
		instanceId, NATIVE_PLUGIN_CONTROL.describeParameters,
	));
	const parameters = readNativePluginParameterDescriptors(answer.parameters);
	if (parameters === null) throw new Error('The native plug-in returned malformed parameters.');
	return parameters;
}

export async function readNativePluginRuntimeParameter(
	instanceId: string,
	index: number,
): Promise<number> {
	const admittedIndex = readNativePluginParameterIndex(index);
	const answer = await requestNativePluginRuntimeControl(
		instanceId, NATIVE_PLUGIN_CONTROL.readParameter, { index: admittedIndex },
	);
	return pluginParameterAnswer(answer, admittedIndex);
}

export async function writeNativePluginRuntimeParameter(
	instanceId: string,
	index: number,
	value: number,
): Promise<number> {
	const admittedIndex = readNativePluginParameterIndex(index);
	const admittedValue = readNativePluginParameterValue(value);
	const answer = await requestNativePluginRuntimeControl(
		instanceId, NATIVE_PLUGIN_CONTROL.writeParameter,
		{ index: admittedIndex, value: admittedValue },
	);
	return pluginParameterAnswer(answer, admittedIndex);
}

function pluginParameterAnswer(value: unknown, index: number): number {
	const answer = record(value);
	if (answer.index !== index) throw new Error('The native plug-in returned a mismatched parameter index.');
	return readNativePluginParameterValue(answer.value);
}

function record(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
		? value as Record<string, unknown> : {};
}
