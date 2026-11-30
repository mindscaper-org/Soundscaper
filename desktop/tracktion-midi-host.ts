/* SPDX-License-Identifier: AGPL-3.0-only */

import { randomUUID } from 'node:crypto';
import { TRACKTION_MIDI_PORT, type TracktionMidiInstrumentInstance } from '../src/common/editor/tracktion-midi-instrument-contract.ts';
import type { NativePluginRegistryView } from '../src/common/editor/native-plugin-host-contract.ts';
import type { HelperPluginHostJobGrant } from './helper-job-grant.ts';
import type { NativePluginPersistentSession, NativePluginRpcOwner } from './native-plugin-helper-adapter.ts';
import type { DesktopPluginRegistry, PluginEntryView } from './plugin-registry.ts';

export interface TracktionMidiInstrumentHost {
	catalog(): Promise<NativePluginRegistryView>;
	changeInstallation(owner: object, installationId: string, allowed?: boolean): Promise<NativePluginRegistryView>;
	open(owner: object, destination: NativePluginRpcOwner, installationId: string, instanceId: string, sampleRate: number): Promise<TracktionMidiInstrumentInstance>;
	authorizeVendorWindow(owner: object, instanceId: string): Promise<string | null>;
	close(owner: object, instanceId: string): Promise<boolean>;
	revokeOwner(owner: object): Promise<void>;
}

type OpenInstrument = Readonly<{
	owner: object;
	installationId: string;
	controller: AbortController;
	session: Promise<NativePluginPersistentSession>;
}>;

export function createTracktionMidiHost(options: Readonly<{
	registry: DesktopPluginRegistry;
	prepareCatalog(): Promise<unknown>;
	rebind(installationId: string): Promise<boolean>;
	isEnabled(): boolean;
	isFormatActive(format: string): boolean;
	canOpenVendorWindow(): boolean;
	changeInstallation(entry: PluginEntryView, installationId: string, allowed: boolean | undefined, signal: AbortSignal): Promise<void>;
	openSession(grant: HelperPluginHostJobGrant, sampleRate: number, maximumFrames: number): Promise<NativePluginPersistentSession>;
}>): TracktionMidiInstrumentHost & { refreshGrants(): Promise<void>; dispose(): Promise<void> } {
	const sessions = new Map<string, OpenInstrument>();
	const vendorWindows = new WeakMap<OpenInstrument, string>();
	const owners = new WeakMap<object, AbortController>();
	let disposed = false;
	const { registry } = options;
	function catalog() {
		return { entries: options.isEnabled() && !disposed ? registry.describe().entries.filter(entry => entry.classification === 'instrument'
			&& isMidiFormat(entry.format) && options.isFormatActive(entry.format)) : [] };
	}
	function findInstallation(id: string) {
		const entry = catalog().entries.find(candidate => candidate.installations.some(installation => installation.installationId === id));
		if (!entry) throw new Error('The selected native MIDI instrument is unavailable.');
		return entry;
	}
	function requireGrant(installationId: string) {
		findInstallation(installationId);
		const grant = registry.hostGrantFor(installationId);
		if (!isMidiFormat(grant.format)) throw new Error('That plug-in format does not support MIDI instrument hosting.');
		return { ...grant, format: grant.format };
	}
	function ownerSignal(owner: object) {
		let controller = owners.get(owner);
		if (!controller) {
			controller = new AbortController();
			owners.set(owner, controller);
		}
		controller.signal.throwIfAborted();
		return controller;
	}
	async function close(instanceId: string, entry: OpenInstrument) {
		if (sessions.get(instanceId) !== entry) return;
		entry.controller.abort();
		sessions.delete(instanceId);
		const session = await entry.session.catch(() => null);
		await session?.close();
	}
	async function refreshGrants() {
		await Promise.all([...sessions].map(async ([id, entry]) => {
			try { requireGrant(entry.installationId); }
			catch { await close(id, entry); }
		}));
	}
	return {
		async catalog() {
			if (options.isEnabled() && !disposed) await options.prepareCatalog();
			return catalog();
		},
		async changeInstallation(owner, installationId, allowed) {
			const { signal } = ownerSignal(owner);
			await options.prepareCatalog();
			signal.throwIfAborted();
			const entry = findInstallation(installationId);
			await options.changeInstallation(entry, installationId, allowed, signal);
			await refreshGrants();
			return catalog();
		},
		async open(owner, destination, installationId, instanceId, sampleRate) {
			const controller = ownerSignal(owner);
			if (!options.isEnabled() || disposed) throw new Error('Native MIDI instruments are disabled.');
			await options.prepareCatalog();
			if (!await options.rebind(installationId)) throw new Error('The native MIDI instrument could not be authenticated.');
			controller.signal.throwIfAborted();
			const grant = requireGrant(installationId);
			if (sessions.has(instanceId) || sessions.size >= 32) throw new Error('The native MIDI instrument session is unavailable.');
			const entry = { owner, installationId, controller: new AbortController(), session: options.openSession(grant, sampleRate, 4096) };
			sessions.set(instanceId, entry);
			try {
				const session = await entry.session;
				entry.controller.signal.throwIfAborted();
				controller.signal.throwIfAborted();
				const current = requireGrant(installationId);
				if (current.binarySha256 !== grant.binarySha256 || current.stableId !== grant.stableId || session.format !== current.format) {
					throw new Error('The native MIDI instrument identity changed while opening.');
				}
				const { name } = findInstallation(installationId);
				const remove = () => { if (sessions.get(instanceId) === entry) sessions.delete(instanceId); };
				void session.closed.then(remove, remove);
				session.transferTo(destination, { channel: TRACKTION_MIDI_PORT, instanceId });
				return { instanceId, name, format: current.format, stablePluginId: current.stableId, binarySha256: current.binarySha256 };
			} catch (error) {
				await close(instanceId, entry);
				throw error;
			}
		},
		async close(owner, instanceId) {
			const entry = sessions.get(instanceId);
			if (entry?.owner !== owner) return false;
			await close(instanceId, entry);
			return true;
		},
		async authorizeVendorWindow(owner, instanceId) {
			const entry = sessions.get(instanceId);
			if (entry?.owner !== owner) throw new Error('The native MIDI instrument session is unavailable.');
			if (!options.canOpenVendorWindow()) return null;
			const session = await entry.session;
			entry.controller.signal.throwIfAborted();
			requireGrant(entry.installationId);
			const capability = vendorWindows.get(entry) ?? session.vendorWindowCapability(randomUUID());
			vendorWindows.set(entry, capability);
			return capability;
		},
		async revokeOwner(owner) {
			const controller = owners.get(owner) ?? new AbortController();
			controller.abort();
			owners.set(owner, controller);
			await Promise.all([...sessions].filter(([, entry]) => entry.owner === owner).map(([id, entry]) => close(id, entry)));
		},
		refreshGrants,
		async dispose() { disposed = true; await refreshGrants(); },
	};
}

function isMidiFormat(format: string): format is 'vst2' | 'vst3' | 'lv2' {
	return format === 'vst2' || format === 'vst3' || format === 'lv2';
}
