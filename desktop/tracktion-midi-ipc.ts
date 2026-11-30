/* SPDX-License-Identifier: AGPL-3.0-only */

import { TRACKTION_MIDI_INSTRUMENT } from '../src/common/editor/tracktion-midi-instrument-contract.ts';
import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import type { NativePluginRpcOwner } from './native-plugin-helper-adapter.ts';
import type { TracktionMidiInstrumentHost } from './tracktion-midi-host.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

/** The trusted window admits instrument identity and a document lease. The helper owns MIDI processing. */
export function registerTracktionMidiIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'> & {
	readonly destination: NativePluginRpcOwner;
	removeHandler(channel: string): void;
}, host?: TracktionMidiInstrumentHost) {
	if (host) scope.handle(TRACKTION_MIDI_INSTRUMENT, (event, value) => {
		const owner = scope.documentFor(event);
		const read = (fields: readonly string[], required = fields) => readClosedDomainRecord(value, 'Tracktion MIDI instrument', fields, required);
		const { kind } = read(['kind', 'instanceId', 'installationId', 'sampleRate', 'allowed'], ['kind']);
		switch (kind) {
			case 'catalog':
				read(['kind']);
				return host.catalog();
			case 'allow':
			case 'select': {
				const fields = read(kind === 'allow' ? ['kind', 'installationId', 'allowed'] : ['kind', 'installationId']);
				if (kind === 'allow' && typeof fields.allowed !== 'boolean') throw new TypeError('Invalid Tracktion instrument allowance.');
				return host.changeInstallation(owner, installationId(fields.installationId), fields.allowed as boolean | undefined);
			}
			case 'open': {
				const fields = read(['kind', 'installationId', 'instanceId', 'sampleRate']);
				const rate = fields.sampleRate;
				if (typeof rate !== 'number' || !Number.isSafeInteger(rate) || rate < 8_000 || rate > 768_000) {
					throw new RangeError('Invalid Tracktion MIDI instrument sample rate.');
				}
				return host.open(owner, scope.destination, installationId(fields.installationId), instanceId(fields.instanceId), rate);
			}
			case 'authorize-vendor':
				return host.authorizeVendorWindow(owner, instanceId(read(['kind', 'instanceId']).instanceId));
			case 'close':
				return host.close(owner, instanceId(read(['kind', 'instanceId']).instanceId));
			default: throw new TypeError('Invalid Tracktion MIDI instrument command.');
		}
	});
	return {
		async revokeOwner(owner: object) { await host?.revokeOwner(owner); },
		dispose() { if (host) scope.removeHandler(TRACKTION_MIDI_INSTRUMENT); },
	};
}

function installationId(value: unknown): string {
	if (typeof value !== 'string' || !/^i[a-f0-9]{15}$/u.test(value)) throw new TypeError('Invalid Tracktion instrument installation.');
	return value;
}

function instanceId(value: unknown): string {
	if (typeof value !== 'string' || !/^midi-instrument-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u.test(value)) {
		throw new TypeError('Invalid Tracktion MIDI instance.');
	}
	return value;
}
