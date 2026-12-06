/* SPDX-License-Identifier: AGPL-3.0-only */
import type { TestContext } from 'node:test';
import type { LegacyAudioImportRequest } from '../../src/common/editor/legacy-audio/legacy-audio-import-protocol.ts';

export function installLegacyAudioTestWorker(context: TestContext, receive: (request: LegacyAudioImportRequest) => unknown,
	options: Readonly<{ restoreOnTerminate?: boolean }> = {},
) {
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
	const restore = () => {
		if (descriptor) Object.defineProperty(globalThis, 'Worker', descriptor);
		else Reflect.deleteProperty(globalThis, 'Worker');
	};
	let terminations = 0;
	class ImportWorker extends EventTarget {
		postMessage(request: LegacyAudioImportRequest, transfer: Transferable[]): void {
			const response = receive(structuredClone(request, { transfer }));
			if (response) this.dispatchEvent(new MessageEvent('message', { data: response }));
		}
		terminate(): void {
			terminations++;
			if (options.restoreOnTerminate) restore();
		}
	}
	Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ImportWorker });
	context.after(restore);
	return () => terminations;
}
