/* SPDX-License-Identifier: AGPL-3.0-only */

import { join } from 'node:path';

import { IPC, PRODUCT_ID } from './constants.js';
import { registerDesktopPluginDiscovery } from './plugin-registration.mjs';
import { DesktopSettingsStore } from './settings.js';
import { createTracktionPluginRuntime } from './tracktion-plugin-runtime.mjs';

/** Use the prepared app's verified plug-in payload and Tracktion's independent consent and settings. */
export async function startTracktionInstalledPlugins({ profile, parentWindow, resourcesPath }) {
	if (PRODUCT_ID !== 'soundscaper') throw new Error('Tracktion requires a prepared Soundscaper desktop runtime.');
	const settings = new DesktopSettingsStore(join(profile, 'settings.json'));
	await settings.load();
	const registration = registerDesktopPluginDiscovery({
		channels: IPC,
		// Discovery and host methods are main-owned. Tracktion has its own project IPC.
		handle: () => undefined,
		ownerFor: () => { throw new Error('Tracktion plug-ins require project authority.'); },
		settings, desktopRoot: import.meta.dirname, userDataPath: profile, parentWindow, resourcesPath, packaged: true,
	});
	try {
		await registration.ready();
		return { library: registration.tracktionEffects(createTracktionPluginRuntime),
			vamp: tracktionAnalyzers(registration.tracktionVamp()), dispose: registration.dispose };
	} catch (error) {
		await registration.dispose();
		throw error;
	}
}

function tracktionAnalyzers({ vamp, availability, enabled, consent, changeConsent }) {
	const isGranted = () => enabled() && consent()?.granted === true;
	const requireGrant = () => { if (!isGranted()) throw new Error('Vamp analyzer discovery has not been authorized.'); };
	const describe = async () => {
		const state = await availability();
		return { available: enabled() && state.payload.status === 'available' && !state.quarantined,
			granted: isGranted(), roots: (consent()?.roots ?? []).map(({ rootId, name, admitted, origin }) => ({ rootId, name, admitted, origin })),
			entries: isGranted() ? vamp.runtime.pluginRegistryEntries() : [] };
	};
	return {
		describe,
		async grant() { await changeConsent('grant'); return describe(); },
		async revoke() { await changeConsent('revoke'); return describe(); },
		async addRoot() { requireGrant(); await changeConsent('add-custom-root'); return describe(); },
		async addStandardRoot(rootId) { requireGrant(); await changeConsent('add-standard-root', rootId); return describe(); },
		async removeRoot(rootId) { await changeConsent('remove-root', rootId); return describe(); },
		async scan(owner, rootId) { requireGrant(); await vamp.scanRoot(owner, { rootId, format: 'vamp' }); return describe(); },
		cancelScan: () => vamp.cancelFormat('vamp'),
		async allow(id, allowed) { requireGrant(); await vamp.setInstallationAllowed(id, allowed); return describe(); },
		async select(id) { requireGrant(); await vamp.selectInstallation(id); return describe(); },
		list: () => isGranted() ? vamp.runtime.catalog() : [],
		start(owner, value) { requireGrant(); return vamp.runtime.start(owner, value); },
		configure(owner, value) { requireGrant(); return vamp.runtime.configure(owner, value); },
		pushPcm(owner, value) { requireGrant(); return vamp.runtime.pushPcm(owner, value); },
		finish(owner, value) { requireGrant(); return vamp.runtime.finish(owner, value); },
		cancel: vamp.runtime.cancel,
		revokeOwner: vamp.revokeOwner,
	};
}
