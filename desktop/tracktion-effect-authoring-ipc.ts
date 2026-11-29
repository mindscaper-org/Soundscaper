/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainArray, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { readNativePluginParameterIndex, readNativePluginParameterValue } from '../src/common/editor/native-plugin-parameters.ts';
import { validateSoundscaperNativePluginStateBytesV1 } from '../src/soundscaper/desktop-native-plugin-state-transport-v1.ts';
import { readTracktionEffectIdentity } from './tracktion-offline-effects.ts';
import type { TracktionPluginLibrary } from './tracktion-plugin-library.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

export const TRACKTION_EFFECT_AUTHORING = 'soundscaper-tracktion:effect-authoring';

export function registerTracktionEffectAuthoringIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>,
	library: TracktionPluginLibrary['authoring']) {
	const operations = new Map<object, AbortController>();
	scope.handle(TRACKTION_EFFECT_AUTHORING, async (event, value) => {
		const owner = scope.documentFor(event);
		const { kind } = readClosedDomainRecord(value, 'Tracktion effect authoring request',
			['kind', 'installationId', 'sampleRate', 'identity', 'bytes', 'changes'], ['kind']);
		if (kind === 'catalog') {
			readClosedDomainRecord(value, 'Tracktion effect catalog request', ['kind']);
			return await library?.catalog() ?? [];
		}
		if (!library) throw new Error('The Tracktion plug-in service is unavailable.');
		if (operations.has(owner)) throw new Error('The Tracktion plug-in service is busy.');
		const operation = new AbortController();
		operations.set(owner, operation);
		try {
			if (kind === 'scan') {
				readClosedDomainRecord(value, 'Tracktion effect scan request', ['kind']);
				return await library.scan(owner, operation.signal);
			}
			if (kind === 'initialize') {
				const { installationId, sampleRate } = readClosedDomainRecord(value, 'Tracktion effect initialization request',
					['kind', 'installationId', 'sampleRate']);
				if (typeof installationId !== 'string' || !/^i[a-f0-9]{15}$/u.test(installationId)) throw new TypeError('Invalid Tracktion installation ID.');
				return await library.initialize(installationId, readSampleRate(sampleRate), operation.signal);
			}
			if (kind === 'parameters' || kind === 'updateParameters') {
				const fields = ['kind', 'identity', 'bytes', 'sampleRate'];
				const { identity, bytes, sampleRate, changes } = readClosedDomainRecord(value, 'Tracktion effect parameter request',
					kind === 'parameters' ? fields : [...fields, 'changes']);
				const request = { identity: readTracktionEffectIdentity(readClosedDomainRecord(identity, 'Tracktion effect identity', ['format', 'stableId', 'sha256'])),
					bytes: validateSoundscaperNativePluginStateBytesV1(bytes), sampleRate: readSampleRate(sampleRate) };
				return kind === 'parameters' ? await library.parameters(request, operation.signal)
					: await library.updateParameters({ ...request, changes: readChanges(changes) }, operation.signal);
			}
			throw new TypeError('Invalid Tracktion effect authoring operation.');
		} finally {
			operations.delete(owner);
		}
	});
	return {
		revoke(owner: object) { operations.get(owner)?.abort(); },
		dispose() { for (const operation of operations.values()) operation.abort(); },
	};
}

function readSampleRate(value: unknown): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 8_000 || value > 192_000) {
		throw new TypeError('Invalid Tracktion effect sample rate.');
	}
	return value;
}

function readChanges(value: unknown) {
	const seen = new Set<number>();
	return readClosedDomainArray(value, 'Tracktion effect parameter changes', 1, 4_096).map(raw => {
		const change = readClosedDomainRecord(raw, 'Tracktion effect parameter change', ['index', 'value']);
		const index = readNativePluginParameterIndex(change.index);
		if (seen.has(index)) throw new TypeError('A Tracktion parameter may be changed once per request.');
		seen.add(index);
		return { index, value: readNativePluginParameterValue(change.value) };
	});
}
