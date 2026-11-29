/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { readClosedDomainArray, readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { readNativePluginParameterIndex, readNativePluginParameterValue } from '../src/common/editor/native-plugin-parameters.ts';
import { validateSoundscaperNativePluginStateBytesV1 } from '../src/soundscaper/desktop-native-plugin-state-transport-v1.ts';
import { readTracktionEffectIdentity } from './tracktion-offline-effects.ts';
import type { TracktionEffectVendorLease, TracktionPluginLibrary } from './tracktion-plugin-library.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

export const TRACKTION_EFFECT_AUTHORING = 'soundscaper-tracktion:effect-authoring';

export function registerTracktionEffectAuthoringIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>,
	library: TracktionPluginLibrary['authoring']) {
	const operations = new Map<object, AbortController>();
	const windows = new Map<object, Readonly<{ id: string; lease: TracktionEffectVendorLease }>>();
	const pending = new Set<Promise<unknown>>();
	let disposed = false;
	scope.handle(TRACKTION_EFFECT_AUTHORING, (event, value) => observe(invoke(scope.documentFor(event), value)));

	function observe<T>(task: Promise<T>): Promise<T> {
		pending.add(task);
		const done = () => { pending.delete(task); };
		void task.then(done, done);
		return task;
	}
	function takeWindow(owner: object) {
		const current = windows.get(owner);
		windows.delete(owner);
		return current;
	}
	function revoke(owner: object): void {
		operations.get(owner)?.abort();
		const window = takeWindow(owner);
		if (window) void observe(window.lease.close()).catch(console.error);
	}

	async function invoke(owner: object, value: unknown): Promise<unknown> {
		if (disposed) throw new Error('The Tracktion plug-in service is closed.');
		const { kind } = readClosedDomainRecord(value, 'Tracktion effect authoring request',
			['kind', 'installationId', 'sampleRate', 'identity', 'bytes', 'changes', 'id', 'save'], ['kind']);
		if (kind === 'catalog') {
			readClosedDomainRecord(value, 'Tracktion effect catalog request', ['kind']);
			return await library?.catalog() ?? [];
		}
		if (!library) throw new Error('The Tracktion plug-in service is unavailable.');
		if (operations.has(owner) || (windows.has(owner) && kind !== 'closeVendorWindow')) {
			throw new Error('The Tracktion plug-in service is busy.');
		}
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
			if (kind === 'parameters' || kind === 'updateParameters' || kind === 'openVendorWindow') {
				const { request, changes } = readSavedEffect(value, kind === 'updateParameters');
				if (kind === 'parameters') return await library.parameters(request, operation.signal);
				if (kind === 'updateParameters') {
					return await library.updateParameters({ ...request, changes: readChanges(changes) }, operation.signal);
				}
				const lease = await library.vendor?.open(request, operation.signal);
				if (!lease) return null;
				if (operation.signal.aborted) {
					await lease.close();
					operation.signal.throwIfAborted();
				}
				const id = randomUUID();
				windows.set(owner, { id, lease });
				return id;
			}
			if (kind === 'closeVendorWindow') {
				const { id, save } = readClosedDomainRecord(value, 'Tracktion vendor close request', ['kind', 'id', 'save']);
				if (typeof id !== 'string' || typeof save !== 'boolean') throw new TypeError('Invalid Tracktion vendor close request.');
				if (windows.get(owner)?.id !== id) return null;
				const { lease } = takeWindow(owner)!;
				try {
					const captured = save ? await lease.capture(operation.signal) : null;
					operation.signal.throwIfAborted();
					return captured;
				} finally { await lease.close(); }
			}
			throw new TypeError('Invalid Tracktion effect authoring operation.');
		} finally {
			operations.delete(owner);
		}
	}
	return {
		revoke,
		async dispose() {
			disposed = true;
			for (const operation of operations.values()) operation.abort();
			for (const owner of windows.keys()) revoke(owner);
			await Promise.allSettled(pending);
		},
	};
}

function readSavedEffect(value: unknown, update: boolean) {
	const fields = ['kind', 'identity', 'bytes', 'sampleRate'];
	const { identity, bytes, sampleRate, changes } = readClosedDomainRecord(value, 'Tracktion saved effect request',
		update ? [...fields, 'changes'] : fields);
	return { request: {
		identity: readTracktionEffectIdentity(readClosedDomainRecord(identity, 'Tracktion effect identity', ['format', 'stableId', 'sha256'])),
		bytes: validateSoundscaperNativePluginStateBytesV1(bytes),
		sampleRate: readSampleRate(sampleRate),
	}, changes };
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
