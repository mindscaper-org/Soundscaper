/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import type { TracktionPluginLibrary } from './tracktion-plugin-library.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

export const TRACKTION_EFFECT_AUTHORING = 'soundscaper-tracktion:effect-authoring';

export function registerTracktionEffectAuthoringIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>,
	library: TracktionPluginLibrary['authoring']) {
	const operations = new Map<object, AbortController>();
	scope.handle(TRACKTION_EFFECT_AUTHORING, async (event, value) => {
		const owner = scope.documentFor(event);
		const { kind, installationId, sampleRate } = readClosedDomainRecord(value, 'Tracktion effect authoring request',
			['kind', 'installationId', 'sampleRate'], ['kind']);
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
			if (kind !== 'initialize' || typeof installationId !== 'string' || !/^i[a-f0-9]{15}$/u.test(installationId)
				|| typeof sampleRate !== 'number' || !Number.isSafeInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
				throw new TypeError('Invalid Tracktion effect initialization request.');
			}
			return await library.initialize(installationId, sampleRate, operation.signal);
		} finally {
			operations.delete(owner);
		}
	});
	return {
		revoke(owner: object) { operations.get(owner)?.abort(); },
		dispose() { for (const operation of operations.values()) operation.abort(); },
	};
}
