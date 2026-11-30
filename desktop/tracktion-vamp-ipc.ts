/* SPDX-License-Identifier: AGPL-3.0-only */

import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

export const TRACKTION_VAMP_REQUEST = 'soundscaper-tracktion:vamp';

/** The authenticated analyzer service has no access to the transport or effect host. */
export interface TracktionVampRuntime {
	describe(): Promise<unknown>;
	grant(): Promise<unknown>;
	revoke(): Promise<unknown>;
	addRoot(): Promise<unknown>;
	addStandardRoot(rootId: string): Promise<unknown>;
	removeRoot(rootId: string): Promise<unknown>;
	scan(owner: object, rootId: string): Promise<unknown>;
	cancelScan(): unknown;
	allow(installationId: string, allowed: boolean): Promise<unknown>;
	select(installationId: string): Promise<unknown>;
	list(): unknown;
	start(owner: object, value: unknown): unknown;
	configure(owner: object, value: unknown): unknown;
	pushPcm(owner: object, value: unknown): unknown;
	finish(owner: object, value: unknown): unknown;
	cancel(owner: object, value: unknown): unknown;
	revokeOwner(owner: object): Promise<unknown>;
}

export function registerTracktionVampIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'>, runtime?: TracktionVampRuntime) {
	scope.handle(TRACKTION_VAMP_REQUEST, (event, value) => invoke(scope.documentFor(event), value));
	return { async revokeOwner(owner: object) { await runtime?.revokeOwner(owner); } };

	function invoke(owner: object, input: unknown): unknown {
		const { kind } = readClosedDomainRecord(input, 'Tracktion Vamp command', ['kind', 'rootId', 'installationId', 'allowed', 'value'], ['kind']);
		if (kind === 'describe') {
			readClosedDomainRecord(input, 'Vamp availability request', ['kind']);
			return runtime?.describe() ?? null;
		}
		if (!runtime) throw new Error('The native Vamp analyzer service is unavailable.');
		switch (kind) {
			case 'grant':
			case 'revoke':
			case 'addRoot':
			case 'cancelScan':
			case 'list':
				readClosedDomainRecord(input, 'Vamp catalog request', ['kind']);
				return runtime[kind]();
			case 'removeRoot':
			case 'addStandardRoot':
			case 'scan': {
				const { rootId } = readClosedDomainRecord(input, 'Vamp scan request', ['kind', 'rootId']);
				if (typeof rootId !== 'string' || !/^[a-z0-9_.:-]{1,128}$/iu.test(rootId)) throw new TypeError('Invalid Vamp root ID.');
				return kind === 'scan' ? runtime.scan(owner, rootId) : runtime[kind](rootId);
			}
			case 'allow': {
				const { installationId, allowed } = readClosedDomainRecord(input, 'Vamp allowance request', ['kind', 'installationId', 'allowed']);
				if (typeof allowed !== 'boolean') throw new TypeError('Invalid Vamp allowance.');
				return runtime.allow(readVampInstallationId(installationId), allowed);
			}
			case 'select': {
				const { installationId } = readClosedDomainRecord(input, 'Vamp selection request', ['kind', 'installationId']);
				return runtime.select(readVampInstallationId(installationId));
			}
			case 'start':
			case 'configure':
			case 'pushPcm':
			case 'finish':
			case 'cancel': {
				const { value } = readClosedDomainRecord(input, 'Vamp session command', ['kind', 'value']);
				return runtime[kind](owner, value);
			}
			default: throw new TypeError('Invalid Tracktion Vamp command.');
		}
	}
}

function readVampInstallationId(value: unknown): string {
	if (typeof value !== 'string' || !/^vi[a-f0-9]{30}$/u.test(value)) throw new TypeError('Invalid Vamp installation ID.');
	return value;
}
