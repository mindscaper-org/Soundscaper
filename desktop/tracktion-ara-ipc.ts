/* SPDX-License-Identifier: AGPL-3.0-only */

import { ARA_CHANNELS, araId, TRACKTION_ARA_DISCOVERY } from '../src/common/editor/ara-contract.ts';
import { TRACKTION_PLUGIN_FOLDERS } from '../src/common/editor/native-plugin-folders-contract.ts';
import type { NativePluginRegistryView } from '../src/common/editor/native-plugin-host-contract.ts';
import { readClosedDomainRecord } from '../src/common/foundation/closed-domain-value.ts';
import { IPC } from './constants.js';
import { HELPER_PLUGIN_FORMATS } from './helper-job-grant.ts';
import type { PluginConsentView } from './plugin-consent.ts';
import type { PluginScanAvailability } from './plugin-scan-service.ts';
import type { TracktionIpcScope } from './tracktion-project-ipc.ts';

export interface TracktionAraRuntime {
	request(owner: object, channel: string, value?: unknown): Promise<unknown>;
	enableDiscovery(): Promise<unknown>;
	setDiscoveryEnabled?(enabled: boolean): Promise<unknown>;
	hasScanRoots?(): Promise<boolean>;
	revokeOwner(owner: object): Promise<unknown>;
}

export function registerTracktionAraIpc(scope: Pick<TracktionIpcScope, 'handle' | 'documentFor'> & {
	removeHandler?(channel: string): void;
}, runtime?: TracktionAraRuntime) {
	const channels: string[] = [...Object.values(ARA_CHANNELS), TRACKTION_ARA_DISCOVERY];
	if (runtime) for (const channel of channels) {
		scope.handle(channel, (event, value) => {
			const owner = scope.documentFor(event);
			return channel === TRACKTION_ARA_DISCOVERY ? discover(runtime, owner, value) : runtime.request(owner, channel, value);
		});
	}
	const setEnabled = runtime?.setDiscoveryEnabled;
	if (runtime && setEnabled) {
		channels.push(TRACKTION_PLUGIN_FOLDERS);
		scope.handle(TRACKTION_PLUGIN_FOLDERS, (event, value) => pluginFolders(runtime, scope.documentFor(event), setEnabled, value));
	}
	return {
		async revokeOwner(owner: object) { await runtime?.revokeOwner(owner); },
		dispose() { if (runtime) for (const channel of channels) scope.removeHandler?.(channel); },
	};
}

const PLUGIN_FORMATS: ReadonlySet<string> = new Set(HELPER_PLUGIN_FORMATS.filter(format => format !== 'fixture'));
const FOLDER_CONSENT = new Set(['grant', 'revoke', 'add-custom-root', 'add-standard-root', 'remove-root']);
const WINE_CONSENT = new Set(['enable-wine-vst3', 'disable-wine-vst3', 'browse-wine', 'clear-wine', 'rescan-wine']);
const VST2_CONSENT = new Set(['enable-x86-vst2', 'disable-x86-vst2']);

async function pluginFolders(runtime: TracktionAraRuntime, owner: object, setEnabled: (enabled: boolean) => Promise<unknown>, value: unknown) {
	const read = (fields: readonly string[], required = fields) => readClosedDomainRecord(value, 'Tracktion plug-in folders', fields, required);
	const { kind } = read(['kind', 'enabled', 'format', 'rootId', 'action'], ['kind']);
	if (kind === 'availability' || kind === 'progress') {
		read(['kind']);
		return await runtime.request(owner, kind === 'availability' ? IPC.nativePluginAvailability : IPC.nativePluginScanProgress);
	}
	if (kind === 'set-enabled') {
		const { enabled } = read(['kind', 'enabled']);
		if (typeof enabled !== 'boolean') throw new TypeError('Invalid Tracktion plug-in discovery setting.');
		return await setEnabled(enabled);
	}
	if (kind === 'has-scan-roots') {
		read(['kind']);
		return await runtime.hasScanRoots?.() ?? false;
	}
	if (kind === 'scan' || kind === 'consent') {
		const { format, rootId, action } = kind === 'scan' ? read(['kind', 'format', 'rootId'])
			: read(['kind', 'format', 'action', 'rootId'], ['kind', 'format', 'action']);
		if (typeof format !== 'string' || !PLUGIN_FORMATS.has(format)) throw new TypeError('Invalid Tracktion plug-in format.');
		if (kind === 'scan') return await runtime.request(owner, IPC.nativePluginScan, { format, rootId: pluginFolderRootId(rootId) });
		if (typeof action !== 'string' || !(FOLDER_CONSENT.has(action)
			|| format === 'vst3' && WINE_CONSENT.has(action) || format === 'vst2' && VST2_CONSENT.has(action))) {
			throw new TypeError('Invalid Tracktion plug-in consent action.');
		}
		const identifyRoot = action === 'add-standard-root' || action === 'remove-root';
		if (!identifyRoot && rootId !== undefined) throw new TypeError('This Tracktion plug-in consent action takes no root.');
		return await runtime.request(owner, IPC.nativePluginConsent, { format, action, ...(identifyRoot && { rootId: pluginFolderRootId(rootId) }) });
	}
	throw new TypeError('Invalid Tracktion plug-in folders command.');
}

function pluginFolderRootId(value: unknown): string {
	if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(value)) {
		throw new TypeError('Invalid Tracktion plug-in folder identifier.');
	}
	return value;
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
