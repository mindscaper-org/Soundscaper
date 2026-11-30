/* SPDX-License-Identifier: AGPL-3.0-only */

import type {
	TracktionCapturedEffectState, TracktionEffectInstallation, TracktionEffectParameter, TracktionEffectParameterChange,
	TracktionEffectParameterUpdate, TracktionEffectStateRequest, TracktionInitialEffectState,
} from '../src/soundscaper/tracktion-effect-contract.ts';
import { installationIdFor } from './plugin-bundle-identity.ts';
import { PluginRegistryError, type DesktopPluginRegistry, type PluginInstallationView } from './plugin-registry.ts';
import type { TracktionMidiInstrumentHost } from './tracktion-midi-host.ts';
import type { TracktionEffectScope, TracktionOfflineEffectHost, TracktionOfflineEffectIdentity, TracktionOfflineEffectInstance } from './tracktion-offline-effects.ts';

export interface TracktionPluginLibrary extends TracktionOfflineEffectHost {
	readonly midi?: TracktionMidiInstrumentHost;
	catalog(): Promise<readonly TracktionEffectInstallation[]>;
	scan(owner: object, signal: AbortSignal): Promise<readonly TracktionEffectInstallation[]>;
	select(installationId: string, signal: AbortSignal): Promise<TracktionOfflineEffectIdentity | null>;
	canOpenStereo(identity: TracktionOfflineEffectIdentity): Promise<boolean>;
	readonly authoring?: Readonly<{
		catalog(): Promise<readonly TracktionEffectInstallation[]>;
		scan(owner: object, signal: AbortSignal): Promise<readonly TracktionEffectInstallation[]>;
		initialize(installationId: string, sampleRate: number, signal: AbortSignal): Promise<TracktionInitialEffectState | null>;
		parameters(request: TracktionEffectStateRequest, signal: AbortSignal): Promise<readonly TracktionEffectParameter[]>;
		updateParameters(request: TracktionEffectParameterUpdate, signal: AbortSignal): Promise<TracktionCapturedEffectState>;
		readonly vendor?: Readonly<{
			open(request: TracktionEffectStateRequest, signal: AbortSignal): Promise<TracktionEffectVendorLease | null>;
		}>;
	}>;
}

export interface TracktionEffectVendorLease {
	capture(signal: AbortSignal): Promise<TracktionCapturedEffectState>;
	close(): Promise<void>;
}

export interface TracktionProfessionalEffectInstance extends TracktionOfflineEffectInstance {
	saveState(): Promise<Uint8Array>;
	readParameters(signal: AbortSignal): Promise<readonly TracktionEffectParameter[]>;
	updateParameters(changes: readonly TracktionEffectParameterChange[], signal: AbortSignal): Promise<TracktionCapturedEffectState>;
	openVendorWindow(): Promise<(() => Promise<TracktionCapturedEffectState>) | null>;
}

type EditableHost = TracktionOfflineEffectInstance & Partial<TracktionProfessionalEffectInstance>;

/** The current registry grant is required both when attaching and when rendering an effect. */
export function createTracktionPluginLibrary(options: Readonly<{
	registry: DesktopPluginRegistry;
	prepareCatalog: () => Promise<unknown>;
	rebind: (installationId: string) => Promise<boolean>;
	scan: (owner: object, signal: AbortSignal) => Promise<unknown>;
	authorize: (choice: TracktionEffectInstallation, signal: AbortSignal) => Promise<unknown>;
	isEnabled: () => boolean;
	isFormatActive: (format: string) => boolean;
	open: (installationId: string, rate: number, frames: number, savedState?: Uint8Array) => Promise<EditableHost | null>;
}>): TracktionPluginLibrary {
	const { registry, isEnabled, isFormatActive } = options;
	function identityFor(installationId: string, scope: TracktionEffectScope = 'render'): TracktionOfflineEffectIdentity | null {
		if (!isEnabled()) return null;
		try {
			const grant = registry.hostGrantFor(installationId);
			if (grant.format === 'fixture' || !isFormatActive(grant.format)) return null;
			const entry = registry.describe().entries.find(({ installations }) => installations.some((entry) => entry.installationId === installationId));
			const installation = entry?.installations.find((entry) => entry.installationId === installationId);
			if (entry?.classification !== 'effect' || !isStereoEffect(installation, scope)) return null;
			return { format: grant.format, stableId: grant.stableId, sha256: grant.binarySha256 };
		} catch (error) {
			if (error instanceof PluginRegistryError) return null;
			throw error;
		}
	}

	function choices(live = false): readonly TracktionEffectInstallation[] {
		if (!isEnabled()) return [];
		return registry.describe().entries.flatMap(({ eligible, ineligibleReason, name, vendor, format, classification, installations, stablePluginId }) => {
			const chosen = installations.find(({ selected }) => selected);
			return (eligible || ineligibleReason === 'allowance-required') && classification === 'effect'
				&& format !== 'fixture' && isFormatActive(format) && isStereoEffect(chosen, 'render') && (!live || isStereoEffect(chosen, 'playback'))
				? [{ id: chosen.installationId, name, vendor, format, allowed: eligible, ...(live && stablePluginId && { stableId: stablePluginId }) }] : [];
		}).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
	}
	async function exactInstallation(identity: TracktionOfflineEffectIdentity, scope: TracktionEffectScope): Promise<string | null> {
		if (!isEnabled()) return null;
		await options.prepareCatalog();
		const installationId = installationIdFor(identity.sha256, identity.stableId);
		if (!await options.rebind(installationId)) return null;
		const current = identityFor(installationId, scope);
		return current?.format === identity.format && current.stableId === identity.stableId && current.sha256 === identity.sha256
			? installationId : null;
	}
	async function select(installationId: string, signal: AbortSignal, live = false): Promise<TracktionOfflineEffectIdentity | null> {
		const choice = choices(live).find(({ id }) => id === installationId);
		if (!choice) throw new Error('The selected stereo effect is unavailable.');
		if (!await options.rebind(installationId)) throw new Error('The selected plug-in installation could not be verified.');
		signal.throwIfAborted();
		if (!choice.allowed) await options.authorize(choice, signal);
		signal.throwIfAborted();
		return identityFor(installationId, live ? 'playback' : 'render');
	}

	async function openSavedEffect(request: TracktionEffectStateRequest, signal: AbortSignal) {
		const { identity, sampleRate, bytes } = request;
		const installationId = await exactInstallation(identity, 'playback');
		signal.throwIfAborted();
		const effect = installationId && await options.open(installationId, sampleRate, 128, bytes);
		if (!installationId || !effect) throw new Error('The saved stereo effect is unavailable.');
		return {
			effect,
			assertAllowed() {
				if (!identityFor(installationId, 'playback')) throw new Error('The saved stereo effect is unavailable.');
			},
		};
	}

	async function withSavedEffect<T>(request: TracktionEffectStateRequest, signal: AbortSignal, run: (effect: EditableHost) => Promise<T>): Promise<T> {
		const { effect, assertAllowed } = await openSavedEffect(request, signal);
		try {
			signal.throwIfAborted();
			const result = await run(effect);
			signal.throwIfAborted();
			assertAllowed();
			return result;
		} finally { await effect.close(); }
	}

	return Object.freeze<TracktionPluginLibrary>({
		async catalog() {
			if (!isEnabled()) return [];
			await options.prepareCatalog();
			return choices();
		},
		async scan(owner, signal) {
			if (!isEnabled()) return [];
			await options.scan(owner, signal);
			return choices();
		},
		select: (installationId, signal) => select(installationId, signal),
		async canOpenStereo(identity) { return !!await exactInstallation(identity, 'playback'); },
		async openStereo(identity, rate, frames, savedState, scope = 'render') {
			const installationId = await exactInstallation(identity, scope);
			return installationId ? await options.open(installationId, rate, frames, savedState) : null;
		},
		authoring: Object.freeze<NonNullable<TracktionPluginLibrary['authoring']>>({
			async catalog() {
				if (!isEnabled()) return [];
				await options.prepareCatalog();
				return choices(true);
			},
			async scan(owner, signal) {
				if (!isEnabled()) return [];
				await options.scan(owner, signal);
				return choices(true);
			},
			async initialize(installationId, sampleRate, signal) {
				const identity = await select(installationId, signal, true);
				if (!identity) return null;
				const effect = await options.open(installationId, sampleRate, 128);
				if (!effect) throw new Error('The installed plug-in no longer exposes a stereo effect.');
				try {
					signal.throwIfAborted();
					if (!effect.saveState) throw new Error('The installed plug-in cannot save its initial state.');
					const bytes = await effect.saveState();
					signal.throwIfAborted();
					return { identity, bytes, latencyFrames: effect.latencyFrames };
				} finally { await effect.close(); }
			},
			parameters: (request, signal) => withSavedEffect(request, signal, async effect => {
				if (!effect.readParameters) throw new Error('The installed plug-in has no parameter control.');
				return await effect.readParameters(signal);
			}),
			updateParameters: (request, signal) => withSavedEffect(request, signal, async effect => {
				if (!effect.updateParameters) throw new Error('The installed plug-in has no parameter control.');
				return await effect.updateParameters(request.changes, signal);
			}),
			vendor: Object.freeze<NonNullable<NonNullable<TracktionPluginLibrary['authoring']>['vendor']>>({
				async open(request, signal) {
					const { effect, assertAllowed } = await openSavedEffect(request, signal);
					let leased = false;
					try {
						signal.throwIfAborted();
						const capture = await effect.openVendorWindow?.();
						if (!capture) return null;
						signal.throwIfAborted();
						assertAllowed();
						leased = true;
						return {
							async capture(closeSignal) {
								assertAllowed();
								closeSignal.throwIfAborted();
								const captured = await capture();
								closeSignal.throwIfAborted();
								assertAllowed();
								return captured;
							},
							close: () => effect.close(),
						};
					} finally { if (!leased) await effect.close(); }
				},
			}),
		}),
	});
}

function isStereoEffect(installation: PluginInstallationView | undefined, scope: TracktionEffectScope): installation is PluginInstallationView {
	return installation !== undefined && (scope === 'playback' ? installation.realtimeSupported : installation.offlineSupported)
		&& installation.topologies.some(({ inputChannels, outputChannels }) => inputChannels === 2 && outputChannels === 2);
}
