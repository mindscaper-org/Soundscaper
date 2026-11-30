/* SPDX-License-Identifier: AGPL-3.0-only */

import { createDurableFileSystem } from './plugin-durable-file-system.mjs';
import { WindowsVst2BridgeConsent } from './project-library-runtime/desktop/windows-vst2-bridge-consent.js';
/** Assembles the plug-in discovery subsystem and registers it on main. */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

import { dialog } from 'electron/main';

import { DesktopPluginConsent } from './project-library-runtime/desktop/plugin-consent.js';
import { DesktopPluginQuarantine } from './project-library-runtime/desktop/plugin-quarantine.js';
import {
	openNativePersistentPluginSession,
} from './project-library-runtime/desktop/native-plugin-helper-adapter.js';
import { createDesktopPluginHostingRuntime } from './plugin-hosting-runtime.mjs';

export { createDesktopPluginHostingRuntime } from './plugin-hosting-runtime.mjs';
import {
	DesktopPluginRegistry,
	pluginObservationFromScanEntry,
} from './project-library-runtime/desktop/plugin-registry.js';
import { DesktopPluginScanService } from './project-library-runtime/desktop/plugin-scan-service.js';
import { createPluginScanProgressSupervisor } from './project-library-runtime/desktop/plugin-scan-progress.js';
import { hasPopulatedPluginScanRoot, scanRootLocation, pluginCandidateIdentity } from './project-library-runtime/desktop/plugin-registration-paths.js';
import { WineVst3Preferences, WINE_VST3_ACTIONS } from './project-library-runtime/desktop/wine-vst3-preferences.js';
import { changeWineVst3Configuration } from './project-library-runtime/desktop/wine-vst3-revocation.js';
import { createDefaultPluginDiscoveryConsent } from './project-library-runtime/desktop/plugin-discovery-defaults.js';
import { bundledJuceEffectsDirectory } from './project-library-runtime/desktop/bundled-juce-effects.js';
import { createBundledPluginStartup } from './project-library-runtime/desktop/bundled-plugin-startup.js';
import { authenticatePluginCandidate } from './plugin-candidate-authentication.mjs';
import { createDesktopNativeAddonHelperSupervisor } from './native-helper-registration.mjs';
import { productionSoundscaperPluginFormatActivated } from './soundscaper-native-activation-policy.mjs';
import { createPluginRegistryAllowanceStore } from './plugin-registry-allowance-store.mjs';
import { authenticatePluginBinary } from './plugin-binary-authentication.mjs';
import { registerDesktopVampAnalyzers } from './vamp-analyzer-registration.mjs';
import { registerDesktopAra } from './ara-registration.mjs';

const CONSENT_FILE = 'native-plugin-consent-v1.json';
const QUARANTINE_FILE = 'native-plugin-quarantine-v1.json';
const ALLOWANCE_FILE = 'native-plugin-allowance-v1.json';
const LEGACY_ALLOWANCE_FILE = 'native-plugin-review-v1.json';

/**
 * The scan service names a fault in the vocabulary of a scan; the durable store
 * names it in the vocabulary of the bytes that misbehaved. The translation is
 * total and explicit: a reason with no entry here is a wiring mistake that has
 * to be heard, never a fault filed under whichever kind happened to be first.
 */
const SCANNER_FAULT_KINDS = new Map([
	['scanner-crash', 'crash'],
	['scanner-hang', 'hang'],
	['malformed-answer', 'malformed-answer'],
	['oversize-answer', 'oversized-answer'],
	['malformed-plugin', 'malformed-answer'],
	['oversize-plugin', 'oversized-answer'],
	['identity-change', 'identity-change'],
]);

/**
 * Adapts the durable quarantine onto the port the scan service holds. The
 * service reports a fault and moves on; deciding what that is in the store's
 * own closed vocabulary, and writing it, is this adapter's whole job.
 */
export function createScannerQuarantinePort(quarantine) {
	let writes = Promise.resolve();
	return Object.freeze({
		isQuarantined: (digest) => quarantine.isQuarantined(digest),
		quarantine: (digest, reason) => {
			// Deferred into the chain rather than raised here: this port is called
			// from inside the service's own fault handling, where throwing would
			// replace the fault being recorded with the failure to record it.
			writes = writes.then(() => quarantine.record({ digest, scope: 'scanner', kind: scannerFaultKind(reason) }));
		},
		/** Awaited by the scan that caused them, so a failed write is that scan's failure too. */
		settle: () => {
			const pending = writes;
			writes = pending.catch(() => undefined);
			return pending;
		},
	});
}

export function recordScannedPlugins(registry, result, {
	identityFor = pluginCandidateIdentity, onRecorded = () => undefined,
	onIdentityChanged = () => undefined,
} = {}) {
	// An oversized root still reports the prefix that fits; those entries are
	// shown to the user, so refusing to record them left every plug-in from a
	// large folder visible in the results yet impossible to allow or host.
	if (!['scanned', 'root-oversized'].includes(result.status)) return [];
	return result.entries.map((entry) => {
		const identity = identityFor(entry.binaryPath);
		const bundleStableIds = result.entries.filter((candidate) => candidate.binaryPath === entry.binaryPath
			&& candidate.binaryBytes === entry.binaryBytes && candidate.binarySha256 === entry.binarySha256)
			.map((candidate) => candidate.stableId);
		// A binary that has gone between the scan and this record is not an
		// installation, and an entry the registry has no verdict for is the
		// scanner's fault: both are refused by name, and neither costs the rest
		// of the answer its place in the inventory.
		if (!identity) {
			return Object.freeze({ status: 'rejected', reason: 'malformed', detail: 'That plug-in binary is no longer there.' });
		}
		try {
			const observation = pluginObservationFromScanEntry(entry, {
				format: result.format,
				platform: process.platform,
				architecture: process.arch,
				identity,
				bundleStableIds,
			});
			const admission = registry.record(observation);
			if (admission.status === 'recorded') onRecorded(observation, admission);
			// A digest that re-claims a different identity lied about what it is;
			// the plan quarantines that immediately and durably, whichever
			// process noticed. Dropping the rejection silently left the binary
			// eligible for the very next scan.
			if (admission.status === 'rejected' && admission.reason === 'identity-change') {
				onIdentityChanged(entry.binarySha256);
			}
			return admission;
		} catch (error) {
			return Object.freeze({ status: 'rejected', reason: 'malformed', detail: describeError(error) });
		}
	});
}

/**
 * The scan job's own answer, on its way past. It is the only point at which
 * main still holds the binary paths behind a scan — the service's outcome is
 * the renderer projection, which drops them by design — so the inventory is
 * filled here and the answer is handed back untouched.
 */
export function observeScannedPlugins(supervisor, registry, {
	isFormatActivated = () => true, onRecorded = () => undefined,
	onIdentityChanged = () => undefined, windowsX86Vst2Enabled = () => false, linuxWineVst3Enabled = () => false,
} = {}) {
	return Object.freeze({
		runJob: async (request) => {
			if (request.kind === 'plugin-scan' && !isFormatActivated(request.grant?.format)) {
				throw new Error('That plug-in format remains behind its production activation gate.');
			}
			let job = request.kind === 'plugin-scan' && request.grant.format === 'vst2' && windowsX86Vst2Enabled()
				? { ...request, grant: { ...request.grant, windowsX86Vst2: true } } : request;
			if (request.kind === 'plugin-scan' && request.grant.format === 'vst3' && linuxWineVst3Enabled()) {
				job = { ...job, grant: { ...job.grant, linuxWineVst3: true } };
			}
			const result = await supervisor.runJob(job);
			if (request.kind === 'plugin-scan') {
				if (request.signal?.aborted) return result;
				if (!isFormatActivated(request.grant?.format)) {
					throw new Error('That plug-in format activation changed while its scan was running.');
				}
				recordScannedPlugins(registry, result, { onRecorded, onIdentityChanged });
			}
			return result;
		},
		snapshot: () => supervisor.snapshot(),
		clearQuarantine: () => supervisor.clearQuarantine(),
		dispose: () => supervisor.dispose(),
	});
}

export function registerDesktopPluginDiscovery({
	channels, handle, ownerFor, settings, supervisor: injectedSupervisor, describePayload: injectedDescribePayload,
	userDataPath, stateDataPath, parentWindow, desktopRoot, packaged, resourcesPath,
	nativePluginStateAuthority = null,
	isPluginHostFormatActivated = productionPluginFormatActivated,
	createPluginHostHelper = null,
	openPersistentPluginSession = openNativePersistentPluginSession,
	prepareBundledOnScan = true,
	vampAnalyzerRuntime = null, vampAnalyzerBackend = null,
	nativePluginBridgeTarget = process.platform === 'win32' ? `win-${process.arch}` : `${process.platform}-${process.arch}`,
}) {
	const durable = createDurableFileSystem();
	const wine = new WineVst3Preferences({ target: nativePluginBridgeTarget, userDataPath,
		applicationRoot: dirname(desktopRoot), packaged, resourcesPath, persist: durable.writeFile,
		chooseExecutable: async () => {
			const result = await dialog.showOpenDialog({ title: 'Choose Wine executable', properties: ['openFile'] });
			return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0];
		} });
	const helper = injectedSupervisor ? null : createDesktopNativeAddonHelperSupervisor({
		desktopRoot,
		packaged,
		resourcesPath,
		role: 'plugin-scanner',
		serviceName: 'soundscaper-native-plugin-scanner', runtimeContext: () => wine.helperConfiguration(),
		payloadKind: 'professional',
	});
	const progress = createPluginScanProgressSupervisor(injectedSupervisor ?? helper.supervisor);
	const supervisor = progress.supervisor;
	const describePayload = injectedDescribePayload ?? helper.describePayload;
	const consentPath = join(userDataPath, CONSENT_FILE);
	const bridgePath = join(userDataPath, 'windows-vst2-x86-consent-v1.json');
	let bridgeState;
	try { bridgeState = JSON.parse(readFileSync(bridgePath, 'utf8')).enabled; } catch { /* use the target's bridge default */ }
	const bridgeConsent = new WindowsVst2BridgeConsent({ target: nativePluginBridgeTarget,
		state: bridgeState, persist: (enabled) => durable.writeFile(bridgePath, JSON.stringify({ enabled })) });
	const quarantine = new DesktopPluginQuarantine({
		filePath: join(stateDataPath ?? userDataPath, QUARANTINE_FILE),
		fileSystem: durable,
	});
	const consent = createConsent(consentPath, async (format) => {
		// The picker is the only way a custom root enters the model, and it is
		// Main owns the picker. The selected custom path is display-only in preferences.
		const window = parentWindow();
		const result = await (window
			? dialog.showOpenDialog(window, { title: pickerTitle(format), properties: ['openDirectory'] })
			: dialog.showOpenDialog({ title: pickerTitle(format), properties: ['openDirectory'] }));
		return result.canceled || result.filePaths.length !== 1 ? null : result.filePaths[0];
	}, { enabled: settings.snapshot().nativePluginDiscoveryEnabled === true,
		isFormatActivated: isPluginHostFormatActivated }, bundledJuceEffectsDirectory({
		applicationRoot: dirname(desktopRoot), packaged, resourcesPath,
	}));
	let consentWrites = Promise.resolve();
	const persistConsent = () => {
		const contents = JSON.stringify(consent.exportState());
		consentWrites = consentWrites.then(
			() => durable.writeFile(consentPath, contents),
			() => durable.writeFile(consentPath, contents),
		);
		return consentWrites;
	};
	const registry = new DesktopPluginRegistry({ linuxWineVst3Enabled: () => wine.enabled, isQuarantined: (digest) => quarantine.isQuarantined(digest),
		isInstallationEnabled: (entry) => entry.architecture !== 'ia32'
			|| entry.platform === 'win32' && entry.format === 'vst2' && bridgeConsent.enabled });
	const allowances = createPluginRegistryAllowanceStore({
		filePath: join(userDataPath, ALLOWANCE_FILE),
		legacyFilePath: join(userDataPath, LEGACY_ALLOWANCE_FILE), fileSystem: durable,
		authenticateBinary: authenticatePluginBinary,
	});
	const scannerQuarantine = createScannerQuarantinePort(quarantine);
	const formatIsActive = (format) => isPluginHostFormatActivated(format) === true;
	const discoveryConsent = Object.freeze({
		isGranted: (format) => formatIsActive(format) && consent.isGranted(format),
	});
	const discoveryRoots = Object.freeze({
		resolve: (rootId, format) => {
			if (!formatIsActive(format)) return null;
			try { return scanRootLocation(consent.resolveRoot(format, rootId)); }
			catch { return null; }
		},
	});
	let bundled;
	const observedSupervisor = observeScannedPlugins(supervisor, registry, {
			isFormatActivated: formatIsActive, onRecorded: (observation, admission) => { allowances.observe(observation, admission); bundled?.observe(observation, admission); }, linuxWineVst3Enabled: () => wine.enabled, windowsX86Vst2Enabled: () => bridgeConsent.enabled,
			onIdentityChanged: (digest) => scannerQuarantine.quarantine(digest, 'identity-change'),
		});
	bundled = createBundledPluginStartup({ registry, supervisor: observedSupervisor, quarantine: scannerQuarantine,
		describePayload, isEnabled: () => settings.snapshot().nativePluginDiscoveryEnabled === true, isFormatActive: formatIsActive,
		authenticate: authenticatePluginCandidate, preferencesPath: join(userDataPath, 'bundled-native-plugin-defaults-v1.json'),
		writeFile: (path, contents) => durable.writeFile(path, contents), allowances });
	const service = new DesktopPluginScanService({
		supervisor: observedSupervisor,
		consent: discoveryConsent,
		quarantine: scannerQuarantine,
		roots: discoveryRoots,
		isEnabled: () => settings.snapshot().nativePluginDiscoveryEnabled === true,
		describePayload,
	});
	const createHostHelper = createPluginHostHelper ?? ((launch) => createDesktopNativeAddonHelperSupervisor({
			desktopRoot,
			packaged,
			resourcesPath,
			role: 'plugin-host',
			serviceName: `soundscaper-native-plugin-${launch.format}-${launch.binarySha256.slice(0, 12)}`,
			runtimeContext: () => wine.helperConfiguration(),
			payloadKind: 'professional',
	}));
	const hosting = nativePluginStateAuthority === null ? null : createDesktopPluginHostingRuntime({
		registry, quarantine, settings, stateBodies: nativePluginStateAuthority,
		isFormatActivated: isPluginHostFormatActivated, createHostHelper,
		openPersistentPluginSession,
	});
	const ara = registerDesktopAra({ handle, ownerFor, registry, settings, consent, quarantine,
		isFormatActive: formatIsActive, desktopRoot, packaged, resourcesPath,
		rebind: (id) => rebindPluginInstallation(allowances, registry, id) });
	const vamp = registerDesktopVampAnalyzers({
		channels, handle, ownerFor, userDataPath, fileSystem: durable, supervisor,
		consent: discoveryConsent, quarantine: scannerQuarantine, roots: discoveryRoots,
		hostQuarantine: quarantine,
		isEnabled: () => settings.snapshot().nativePluginDiscoveryEnabled === true,
		describePayload, desktopRoot, packaged, resourcesPath,
		...(vampAnalyzerRuntime ? { runtime: vampAnalyzerRuntime } : {}),
		...(vampAnalyzerBackend ? { backend: vampAnalyzerBackend } : {}),
		effects: Object.freeze({ service, registry, allowances, hosting, isFormatActive: formatIsActive, ready: bundled.ready,
			prepareBundledOnScan,
			onInstallationAllowed: bundled.setAllowed,
			onInstallationRevoked: (id) => ara.withdrawInstallation(id),
			settleQuarantine: () => scannerQuarantine.settle() }),
	});

	handle(channels.nativePluginAvailability, async () => Object.freeze({
		...(await service.availability()),
		consent: Object.freeze({ ...activatedConsentProjection(consent.describe(), formatIsActive),
			windowsX86Vst2: bridgeConsent.describe(), linuxWineVst3: await wine.describe() }),
		quarantine: quarantine.snapshot(),
	}));
	handle(channels.nativePluginScanProgress, () => Object.freeze({
		enabled: settings.snapshot().nativePluginDiscoveryEnabled === true, scanProgress: progress.getSnapshot(),
	}));
	handle(channels.nativePluginConsent, async (event, value) => {
		void ownerFor(event);
		const format = String(value?.format || '');
		const action = String(value?.action || '');
		if (format === 'vst3' && WINE_VST3_ACTIONS.includes(action)) {
			service.cancelFormat('vst3');
			await changeWineVst3Configuration(wine, action, registry, hosting?.isolation);
			return wine.describe();
		}
		if (!formatIsActive(format) && !(format === 'vst2' && action === 'disable-x86-vst2')) {
			throw new Error('That plug-in format remains blocked by production policy and source activation.');
		}
		if (format === 'vst2' && ['enable-x86-vst2', 'disable-x86-vst2'].includes(action)) {
			await bridgeConsent.setEnabled(action === 'enable-x86-vst2');
			service.cancelFormat(format);
			for (const entry of registry.describe().entries.filter((entry) => entry.format === 'vst2')) {
				for (const installation of entry.installations.filter((item) => item.architecture === 'ia32')) {
					const digest = registry.digestFor(installation.installationId);
					if (bridgeConsent.enabled) hosting?.isolation.restoreDigest(digest);
					else hosting?.isolation.revokeDigest(digest);
				}
			}
			return bridgeConsent.describe();
		}
		const outcome = await applyConsentAction(consent, {
			action,
			format,
			rootId: String(value?.rootId || ''),
		});
		if (action === 'revoke' || action === 'remove-root') {
			if (format === 'vst3') await ara.disable();
			service.cancelFormat(format);
			vamp.cancelFormat(format);
		}
		if (!formatIsActive(format)) {
			consent.revoke(format);
			service.cancelFormat(format);
			vamp.cancelFormat(format);
			await persistConsent();
			throw new Error('That plug-in format activation changed before consent completed.');
		}
		await persistConsent();
		return outcome;
	});
	handle(channels.nativePluginClearQuarantine, async (event, value) => {
		void ownerFor(event);
		const clearance = String(value?.clearance || '');
		if (clearance !== 'rescan' && clearance !== 're-enable') {
			throw new Error('A plug-in quarantine is cleared only by an explicit rescan or re-enable.');
		}
		const digest = String(value?.digest || '');
		// A fault write still in flight lands before the clearance, so the user
		// clears the quarantine that exists rather than racing its record.
		await Promise.all([scannerQuarantine.settle(), hosting?.settleQuarantineWrites(), vamp.settleQuarantineWrites(), ara.settleQuarantineWrites()]);
		const scannerFault = quarantine.describe(digest)?.scope === 'scanner';
		const cleared = await quarantine.clear(digest, clearance);
		if (cleared && scannerFault) service.clearQuarantine();
		if (cleared) bundled.cancel();
		// The in-memory hold releases with the durable one, or an explicit
		// re-enable would leave the digest dead until the editor restarts.
		const restored = hosting ? hosting.isolation.restoreDigest(digest) : false;
		return Object.freeze({ cleared: cleared || restored });
	});
	handle(channels.nativePluginInstantiate, async (event, value) => {
		await bundled.ready();
		await rebindPluginInstallation(allowances, registry, value?.installationId);
		const runtime = requireHosting(hosting);
		const owner = ownerFor(event);
		const instance = await runtime.service.instantiate(owner, value);
		try {
			await runtime.openRealtime(owner, instance.instanceId, event.sender, value?.sampleRate);
			return instance;
		} catch (error) {
			runtime.service.close(owner, instance.instanceId);
			throw error;
		}
	});
	handle(channels.nativePluginRunOffline, (event, value) =>
		requireHosting(hosting).service.runOffline(ownerFor(event), value?.instanceId));
	handle(channels.nativePluginSetBypassed, (event, value) =>
		requireHosting(hosting).service.setBypassed(ownerFor(event), value));
	handle(channels.nativePluginPersistState, (event, value) =>
		requireHosting(hosting).persistState(ownerFor(event), value));
	handle(channels.nativePluginRestoreState, (event, value) =>
		requireHosting(hosting).restoreState(ownerFor(event), value));
	handle(channels.nativePluginOpenVendorUi, (event, value) =>
		requireHosting(hosting).service.openVendorUi(ownerFor(event), value?.instanceId));
	handle(channels.nativePluginCloseVendorUi, (event, value) =>
		requireHosting(hosting).service.closeVendorUi(ownerFor(event), value));
	handle(channels.nativePluginCloseInstance, async (event, value) => {
		const runtime = requireHosting(hosting);
		const owner = ownerFor(event);
		await runtime.closeRealtime(value?.instanceId);
		return runtime.service.close(owner, value?.instanceId);
	});
	return Object.freeze({
		service,
		hostService: hosting?.service ?? null,
		hostIsolation: hosting?.isolation ?? null,
		supervisorPort: supervisor,
		registry,
		quarantine,
		tracktionEffects: (createRuntime) => createRuntime({ registry, allowances, quarantine, bundled, consent, service,
			parentWindow, settings, isFormatActive: formatIsActive, openPersistentPluginSession, createHostHelper,
			settleScanFaults: scannerQuarantine.settle }),
		tracktionVamp: () => ({ vamp, availability: () => service.availability(),
			enabled: () => formatIsActive('vamp') && settings.snapshot().nativePluginDiscoveryEnabled === true,
			consent: () => consent.describe().formats.find(entry => entry.format === 'vamp'),
			async changeConsent(action, rootId) {
				if (!formatIsActive('vamp')) throw new Error('Vamp analyzers are unavailable on this target.');
				await applyConsentAction(consent, { action, format: 'vamp', rootId });
				if (action === 'revoke' || action === 'remove-root') await vamp.disable();
				await persistConsent();
			},
		}),
		settlePluginQuarantineWrites: () => Promise.all([
			hosting?.settleQuarantineWrites(), vamp.settleQuarantineWrites(), ara.settleQuarantineWrites(),
		]),
		ready: async ({ prepareBundled = true } = {}) => {
			await Promise.all([quarantine.load(), wine.ready()]);
			await persistConsent();
			if (prepareBundled) void bundled.ready().catch(error => console.error('Bundled plug-in startup failed:', error));
			return Object.freeze([]);
		},
		async hasScanRoots() {
			return settings.snapshot().nativePluginDiscoveryEnabled === true && !supervisor.snapshot().quarantined
				&& await hasPopulatedPluginScanRoot(consent.describe().formats, discoveryRoots.resolve);
		},
		setEnabled: async (enabled) => {
			const result = await settings.setNativePluginDiscoveryEnabled(enabled === true);
			if (!result) {
				service.cancelAll();
				bundled.cancel();
				const vampDisabled = vamp.disable();
				await ara.disable();
				await hosting?.closeAll();
				hosting?.service.closeAll();
				await vampDisabled;
			}
			return result;
		},
		revokeOwner: (owner) => {
			service.revokeOwner(owner);
			void hosting?.revokeOwner(owner);
			hosting?.service.revokeOwner(owner);
			return Promise.all([vamp.revokeOwner(owner), ara.revokeOwner(owner)]);
		},
		dispose: async () => {
			void hosting?.closeAll();
			hosting?.service.dispose();
			service.dispose();
			bundled.dispose();
			await vamp.dispose();
			await ara.dispose();
		},
	});
}

/** Resolve machine activation for every known format from authenticated machine state. */
export function productionPluginFormatActivated() {
	return productionSoundscaperPluginFormatActivated(...arguments);
}

function activatedConsentProjection(projection, isActive) {
	return Object.freeze({
		...projection,
		scanningEnabled: projection.formats.some((entry) => isActive(entry.format)
			&& entry.granted && entry.roots.some((root) => root.admitted)),
		formats: Object.freeze(projection.formats.map((entry) => isActive(entry.format)
			? entry
			: Object.freeze({ ...entry, supported: false, granted: false, roots: Object.freeze([]) }))),
	});
}


function requireHosting(hosting) {
	if (!hosting) throw new Error('Native plug-in hosting is unavailable outside Soundscaper V11.');
	return hosting;
}

async function rebindPluginInstallation(allowances, registry, installationId) {
	if (await allowances.rebind(registry, installationId)) return;
	try { registry.hostDescriptorFor(installationId); }
	catch { throw new Error('That persisted plug-in installation could not be re-authenticated.'); }
}

/**
 * The action set is closed. An action this build does not implement is refused
 * rather than interpreted, because the one reading an authorization surface
 * must never fall back to is the one that grants.
 */
async function applyConsentAction(consent, { action, format, rootId }) {
	if (action === 'grant') consent.grant(format);
	else if (action === 'revoke') consent.revoke(format);
	else if (action === 'add-custom-root') return consent.addCustomRoot(format);
	else if (action === 'add-standard-root') return consent.admitStandardRoot(format, rootId);
	else if (action === 'remove-root') consent.removeRoot(format, rootId);
	else throw new Error('That is not an admitted plug-in consent action.');
	return consent.describe();
}

/**
 * Consent is restored before the first handler can be called, so the read is
 * synchronous: a renderer that asked about a format while the file was still
 * being read would be told the user had consented to nothing. A file that
 * cannot be trusted starts the format table empty rather than refusing to
 * start, exactly as the durable quarantine does.
 */
function createConsent(filePath, pickDirectory, defaults, bundledEffectsDirectory) {
	const state = readConsentState(filePath);
	const options = { pickDirectory, homeDirectory: homedir(), bundledEffectsDirectory };
	if (state === undefined) return createDefaultPluginDiscoveryConsent(options, defaults);
	if (state === null) return new DesktopPluginConsent(options);
	try {
		return new DesktopPluginConsent({ ...options, state });
	} catch (error) {
		console.error('The persisted plug-in consent was not admitted; starting with none:', error);
		return new DesktopPluginConsent(options);
	}
}

function readConsentState(filePath) {
	try {
		return JSON.parse(readFileSync(filePath, 'utf8'));
	} catch (error) {
		if (error?.code === 'ENOENT') return undefined;
		if (error?.code !== 'ENOENT') {
			console.error('The persisted plug-in consent could not be read; starting with none:', error);
		}
		return null;
	}
}

function describeError(error) {
	return error instanceof Error ? error.message : String(error);
}

function scannerFaultKind(reason) {
	const kind = SCANNER_FAULT_KINDS.get(reason);
	if (!kind) throw new Error(`The plug-in scanner reported an unmapped fault reason: ${String(reason)}.`);
	return kind;
}

function pickerTitle(format) {
	return `Choose a ${format} folder to scan`;
}
