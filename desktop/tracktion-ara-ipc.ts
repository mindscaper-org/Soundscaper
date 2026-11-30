/* SPDX-License-Identifier: AGPL-3.0-only */

import { ARA_CHANNELS, araId, TRACKTION_ARA_DISCOVERY } from '../src/common/editor/ara-contract.ts';
import type { NativePluginRegistryView } from '../src/common/editor/native-plugin-host-contract.ts';
import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { IPC } from './constants.js';
import type { PluginConsentView } from './plugin-consent.ts';
import type { PluginScanAvailability } from './plugin-scan-service.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

export interface TracktionAraRuntime {
	request(owner: object, channel: string, value?: unknown): Promise<unknown>;
	enableDiscovery(): Promise<unknown>;
	revokeOwner(owner: object): Promise<unknown>;
}

export function registerTracktionAraIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'> & {
	removeHandler?(channel: string): void;
}, runtime?: TracktionAraRuntime) {
	const channels = [...Object.values(ARA_CHANNELS), TRACKTION_ARA_DISCOVERY];
	if (runtime) for (const channel of channels) {
		scope.handle(channel, (event, value) => {
			const owner = scope.documentFor(event);
			return channel === TRACKTION_ARA_DISCOVERY ? discover(runtime, owner, value) : runtime.request(owner, channel, value);
		});
	}
	return {
		async revokeOwner(owner: object) { await runtime?.revokeOwner(owner); },
		dispose() { if (runtime) for (const channel of channels) scope.removeHandler?.(channel); },
	};
}

async function discover(runtime: TracktionAraRuntime, owner: object, value: unknown): Promise<unknown> {
	const read = (fields: readonly string[], required = fields) => readClosedDomainRecord(value, 'Tracktion ARA discovery', fields, required);
	const { kind } = read(['kind', 'installationId', 'allowed', 'rootId', 'action'], ['kind']);
	const request = (channel: string, fields?: unknown) => runtime.request(owner, channel, fields);
	const inventory = async () => {
		const { entries } = await request(IPC.nativePluginInventory) as NativePluginRegistryView;
		return { entries: entries.filter(entry => entry.format === 'vst3') };
	};
	switch (kind) {
		case 'enable':
			read(['kind']);
			return runtime.enableDiscovery();
		case 'inventory':
			read(['kind']);
			return inventory();
		case 'availability': {
			read(['kind']);
			const state = await request(IPC.nativePluginAvailability) as PluginScanAvailability & { consent: PluginConsentView };
			const formats = state.consent.formats.filter(format => format.format === 'vst3');
			return { ...state, formats: state.formats.filter(format => format.format === 'vst3'), consent: {
				formats, scanningEnabled: formats.some(format => format.supported && format.granted && format.roots.some(root => root.admitted)),
			} };
		}
		case 'consent': {
			const { action, rootId } = read(['kind', 'action', 'rootId'], ['kind', 'action']);
			if (action === 'add-standard-root') return request(IPC.nativePluginConsent, { format: 'vst3', action, rootId: araId(rootId) });
			if ((action !== 'grant' && action !== 'add-custom-root') || rootId !== undefined) throw new TypeError('Invalid ARA consent action.');
			return request(IPC.nativePluginConsent, { format: 'vst3', action });
		}
		case 'scan': {
			const { rootId } = read(['kind', 'rootId']);
			return request(IPC.nativePluginScan, { format: 'vst3', rootId: araId(rootId) });
		}
		case 'allow':
		case 'select': {
			const fields = read(kind === 'allow' ? ['kind', 'installationId', 'allowed'] : ['kind', 'installationId']);
			const installationId = araId(fields.installationId);
			if (kind === 'allow' && fields.allowed !== true) throw new TypeError('ARA requires an explicit allowance.');
			if (!(await inventory()).entries.some(entry => entry.installations.some(value => value.installationId === installationId))) {
				throw new Error('ARA requires a registered VST3 installation.');
			}
			if (kind === 'allow') return request(IPC.nativePluginSetInstallationAllowed, { installationId, allowed: true });
			return request(IPC.nativePluginSelectInstallation, { installationId });
		}
		default: throw new TypeError('Invalid Tracktion ARA discovery command.');
	}
}
