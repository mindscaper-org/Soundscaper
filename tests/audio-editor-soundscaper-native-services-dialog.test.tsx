/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
	resolveSoundscaperNativeServicesBridge,
	type NativePluginAvailability, type SoundscaperNativeServicesBridge,
} from '../src/common/editor/ui/soundscaper-native-services-bridge.ts';
import {
	EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE,
	reduceSoundscaperNativeServicesDialog, runSoundscaperNativeServicesAction,
	soundscaperNativeServicesActionKey,
	type SoundscaperNativeServicesDialogAction, type SoundscaperNativeServicesDialogState,
} from '../src/common/editor/ui/soundscaper-native-services-dialog-model.ts';
import SoundscaperNativeServicesDialog from '../src/common/editor/ui/dialogs/SoundscaperNativeServicesDialog.tsx';
import { createSoundscaperNativeServicesSurfaceHost } from '../src/common/editor/ui/workspace/SoundscaperNativeServicesSurface.tsx';

function availability(overrides: Partial<NativePluginAvailability> = {}): NativePluginAvailability {
	return {
		enabled: true,
		quarantined: false,
		payload: { status: 'available', reason: null },
		formats: [{ format: 'fixture', consented: true }],
		consent: {
			scanningEnabled: true,
			formats: [{
				format: 'fixture',
				supported: true,
				granted: true,
				roots: [
					{ rootId: 'r1', origin: 'standard', name: 'System fixture folder', admitted: true },
					{ rootId: 'r2', origin: 'standard', name: 'User fixture folder', admitted: false },
				],
			}],
		},
		quarantine: {
			loaded: true,
			degraded: false,
			records: [{ digest: 'a'.repeat(64), scope: 'plugin', kind: 'scanner-crash', quarantinedAt: 1 }],
			pendingFaults: 0,
		},
		...overrides,
	};
}

function fakeBridge(overrides: Partial<SoundscaperNativeServicesBridge> = {}) {
	const calls: unknown[][] = [];
	const bridge = {
		nativeAudioHelperAvailability: () => {
			calls.push(['nativeAudioHelperAvailability']);
			return Promise.resolve({
				enabled: true,
				quarantined: false,
				payload: { status: 'available', reason: null, detail: '' },
				backends: ['alsa'],
			});
		},
		setNativeAudioHelperEnabled: (enabled) => {
			calls.push(['setNativeAudioHelperEnabled', enabled]);
			return Promise.resolve(enabled);
		},
		describeNativeAudioBackend: (request) => {
			calls.push(['describeNativeAudioBackend', request.backend]);
			return Promise.resolve({
				status: 'described',
				inventory: {
					backend: 'alsa',
					status: 'ready',
					detail: '',
					devices: [{ handle: 'h1', label: 'Built-in', direction: 'output' }],
				},
			});
		},
		nativePluginAvailability: () => {
			calls.push(['nativePluginAvailability']);
			return Promise.resolve(availability());
		},
		setNativePluginConsent: (request: unknown) => {
			calls.push(['setNativePluginConsent', request]);
			return Promise.resolve({ scanningEnabled: true, formats: [] });
		},
		scanNativePlugins: (request) => {
			calls.push(['scanNativePlugins', request.format, request.rootId]);
			return Promise.resolve({
				status: 'described',
				scan: {
					format: 'fixture',
					status: 'scanned',
					detail: 'two plug-ins',
					entries: [{
						stableId: 's1', name: 'Proof Gain', vendor: 'Soundscaper', version: '1.0.0',
						classification: 'effect', compatibility: 'compatible',
					}],
				},
			});
		},
		listNativePlugins: () => {
			calls.push(['listNativePlugins']);
			return Promise.resolve({ entries: [] });
		},
		clearNativePluginQuarantine: (request: unknown) => {
			calls.push(['clearNativePluginQuarantine', request]);
			return Promise.resolve(true);
		},
		openNativeAudioSession: (request: unknown) => {
			calls.push(['openNativeAudioSession', request]);
			return Promise.resolve({ status: 'opened', sessionId: 'audio_session_01', backend: 'alsa' });
		},
		bindNativeAudioSession: (request: unknown) => {
			calls.push(['bindNativeAudioSession', request]);
			return Promise.resolve({ status: 'bound', generation: 1 });
		},
		nativeAudioSessionStatus: (request: unknown) => {
			calls.push(['nativeAudioSessionStatus', request]);
			return Promise.resolve({
				sessionId: 'audio_session_01', state: 'open', backend: 'alsa', calibrationFrames: null,
			});
		},
		reportNativeAudioSessionTransfer: (request: unknown) => {
			calls.push(['reportNativeAudioSessionTransfer', request]);
			return Promise.resolve({});
		},
		reportNativeAudioSessionLoss: (request: unknown) => {
			calls.push(['reportNativeAudioSessionLoss', request]);
			return Promise.resolve({});
		},
		calibrateNativeAudioSession: (request: unknown) => {
			calls.push(['calibrateNativeAudioSession', request]);
			return Promise.resolve({
				sessionId: 'audio_session_01', state: 'bound', backend: 'alsa', calibrationFrames: 32,
			});
		},
		closeNativeAudioSession: (request: unknown) => {
			calls.push(['closeNativeAudioSession', request]);
			return Promise.resolve(true);
		},
		setNativePluginInstallationAllowed: (request: unknown) => {
			calls.push(['setNativePluginInstallationAllowed', request]);
			return Promise.resolve({ entries: [] });
		},
		selectNativePluginInstallation: (request: unknown) => {
			calls.push(['selectNativePluginInstallation', request]);
			return Promise.resolve({ entries: [] });
		},
		instantiateNativePlugin: (request: unknown) => {
			calls.push(['instantiateNativePlugin', request]);
			return Promise.resolve(pluginInstance());
		},
		runNativePluginOffline: (request: unknown) => {
			calls.push(['runNativePluginOffline', request]);
			return Promise.resolve({ instance: pluginInstance({ latencySamples: 32 }), blocksRendered: 8, renderedSha256: 'a'.repeat(64) });
		},
		setNativePluginBypassed: (request: Readonly<{ bypassed: boolean }>) => {
			calls.push(['setNativePluginBypassed', request]);
			return Promise.resolve(pluginInstance({ bypassed: request.bypassed }));
		},
		persistNativePluginState: (request: Readonly<{ generation: number }>) => {
			calls.push(['persistNativePluginState', request]);
			const sha256 = 'b'.repeat(64);
			return Promise.resolve({
				outcome: { status: 'persisted' },
				projectState: { stateBody: { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: 0, sha256 } },
			});
		},
		restoreNativePluginState: (request: unknown) => {
			calls.push(['restoreNativePluginState', request]);
			return Promise.resolve({});
		},
		openNativePluginVendorUi: (request) => {
			calls.push(['openNativePluginVendorUi', request]);
			return Promise.resolve({ status: 'opened', window: {
				windowHandleId: 'window_01', instanceId: request.instanceId,
				surface: 'helper-owned-top-level',
			} });
		},
		closeNativePluginVendorUi: (request: unknown) => {
			calls.push(['closeNativePluginVendorUi', request]);
			return Promise.resolve(true);
		},
		closeNativePluginInstance: (request: unknown) => {
			calls.push(['closeNativePluginInstance', request]);
			return Promise.resolve(true);
		},
		...overrides,
	} as SoundscaperNativeServicesBridge;
	return { bridge, calls };
}

function pluginInstance(overrides: Readonly<Record<string, unknown>> = {}) {
	return {
		instanceId: 'plugin_instance_01', format: 'fixture', state: 'hosted',
		bypassed: false, latencySamples: 0, ...overrides,
	};
}

test('the desktop bridge resolver requires native audio transfer and loss reporting', () => {
	const complete = fakeBridge().bridge;
	assert.equal(resolveSoundscaperNativeServicesBridge({ scapeDesktop: { v1: complete } }), complete);
	for (const missing of ['reportNativeAudioSessionTransfer', 'reportNativeAudioSessionLoss'] as const) {
		assert.equal(resolveSoundscaperNativeServicesBridge({
			scapeDesktop: { v1: { ...complete, [missing]: undefined } },
		}), null);
	}
});

async function settle(
	state: SoundscaperNativeServicesDialogState,
	bridge: SoundscaperNativeServicesBridge,
	action: SoundscaperNativeServicesDialogAction,
) {
	const begun = reduceSoundscaperNativeServicesDialog(state, { type: 'begin', action });
	assert.equal(begun.pending, soundscaperNativeServicesActionKey(action), 'the surface must announce work in flight');
	return reduceSoundscaperNativeServicesDialog(begun, await runSoundscaperNativeServicesAction(bridge, action));
}

test('a quarantined digest is cleared from the product surface by rescan and by re-enabling', async () => {
	const { bridge, calls } = fakeBridge({
		nativePluginAvailability: () => Promise.resolve(availability({
			quarantine: { loaded: true, degraded: false, records: [], pendingFaults: 0 },
		})),
	});
	const digest = 'a'.repeat(64);

	const rescanned = await settle(EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, bridge, {
		type: 'clear-quarantine', digest, clearance: 'rescan',
	});
	const reEnabled = await settle(EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, bridge, {
		type: 'clear-quarantine', digest, clearance: 're-enable',
	});

	assert.deepEqual(calls.filter(([name]) => name === 'clearNativePluginQuarantine'), [
		['clearNativePluginQuarantine', { digest, clearance: 'rescan' }],
		['clearNativePluginQuarantine', { digest, clearance: 're-enable' }],
	]);
	assert.equal(rescanned.error, '');
	assert.equal(reEnabled.error, '');
	assert.equal(rescanned.pending, null);
	assert.deepEqual(rescanned.plugins?.quarantine.records, [], 'clearing must re-read the quarantine it emptied');
});

test('the menu dialog drives isolated hosting, DSP, bypass and opaque state custody', async () => {
	const { bridge, calls } = fakeBridge();
	let state = await settle(EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, bridge,
		{ type: 'set-plugin-allowed', installationId: 'i0123456789abcde', allowed: true });
	state = await settle(state, bridge,
		{ type: 'select-plugin-installation', installationId: 'i0123456789abcde' });
	state = await settle(state, bridge, {
		type: 'instantiate-plugin', installationId: 'i0123456789abcde',
	});
	state = await settle(state, bridge, {
		type: 'run-plugin-offline', instanceId: 'plugin_instance_01',
	});
	assert.equal(state.pluginOffline?.blocksRendered, 8);
	state = await settle(state, bridge, {
		type: 'set-plugin-bypassed', instanceId: 'plugin_instance_01', bypassed: true,
	});
	state = await settle(state, bridge, {
		type: 'persist-plugin-state', instanceId: 'plugin_instance_01', generation: 1,
		bytes: new Uint8Array(),
	});
	assert.equal(state.pluginStateBody?.byteLength, 0);
	state = await settle(state, bridge, {
		type: 'restore-plugin-state', instanceId: 'plugin_instance_01', generation: 2,
		stateBody: state.pluginStateBody,
	});
	state = await settle(state, bridge, {
		type: 'open-plugin-vendor-ui', instanceId: 'plugin_instance_01',
	});
	assert.equal(state.pluginVendorWindow?.windowHandleId, 'window_01');
	state = await settle(state, bridge, {
		type: 'close-plugin-vendor-ui', instanceId: 'plugin_instance_01', windowHandleId: 'window_01',
	});
	assert.equal(state.pluginVendorWindow, null);
	state = await settle(state, bridge, { type: 'close-plugin', instanceId: 'plugin_instance_01' });
	assert.equal(state.pluginInstance, null);
	assert.equal(state.pluginStateBody, null,
		'closing an instance must retire the opaque state that only that instance owns');
	assert.equal(state.pluginStateGeneration, 0,
		'a later instance must not inherit the closed instance state generation');
	assert.deepEqual(calls.filter(([name]) => [
		'setNativePluginInstallationAllowed', 'selectNativePluginInstallation', 'instantiateNativePlugin', 'runNativePluginOffline',
		'setNativePluginBypassed', 'persistNativePluginState', 'restoreNativePluginState',
		'openNativePluginVendorUi', 'closeNativePluginVendorUi',
		'closeNativePluginInstance',
	].includes(String(name))).map(([name]) => name), [
		'setNativePluginInstallationAllowed', 'selectNativePluginInstallation', 'instantiateNativePlugin', 'runNativePluginOffline',
		'setNativePluginBypassed', 'persistNativePluginState', 'restoreNativePluginState',
		'openNativePluginVendorUi', 'closeNativePluginVendorUi',
		'closeNativePluginInstance',
	]);
});

test('a desktop shell without the clearance call refuses instead of pretending the quarantine went', async () => {
	const { bridge } = fakeBridge({ clearNativePluginQuarantine: undefined });

	const state = await settle(EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, bridge, {
		type: 'clear-quarantine', digest: 'b'.repeat(64), clearance: 'rescan',
	});

	assert.notEqual(state.error, '');
	assert.equal(state.pending, null);
});

test('consent and root admission go through the bridge and re-read what the tier now allows', async () => {
	const { bridge, calls } = fakeBridge();

	const admitted = await settle(EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, bridge, {
		type: 'consent', format: 'fixture', consent: 'add-standard-root', rootId: 'r2',
	});
	await settle(EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE, bridge, {
		type: 'consent', format: 'fixture', consent: 'add-custom-root',
	});

	assert.deepEqual(calls.filter(([name]) => name === 'setNativePluginConsent').map(([, request]) => request), [
		{ format: 'fixture', action: 'add-standard-root', rootId: 'r2' },
		{ format: 'fixture', action: 'add-custom-root', rootId: '' },
	]);
	assert.equal(admitted.plugins?.consent.formats[0]?.format, 'fixture');
});

test('the manager is an accessible modal for installed plugins and quarantine, with scanning settings in preferences', () => {
	const seeded: SoundscaperNativeServicesDialogState = {
		...EMPTY_SOUNDSCAPER_NATIVE_SERVICES_DIALOG_STATE,
		audio: {
			enabled: true, quarantined: false,
			payload: { status: 'available', reason: null, detail: '' }, backends: ['alsa'],
		},
		plugins: availability(),
		registry: {
			entries: [{
				entryId: 'e1', format: 'fixture', name: 'Proof Gain', vendor: 'Soundscaper',
				eligible: true, ineligibleReason: null,
				installations: [{ installationId: 'i1', version: '1.0.0', allowed: true, selected: true, quarantined: false }],
			}],
		},
	};

	const markup = renderToStaticMarkup(<SoundscaperNativeServicesDialog
		bridge={fakeBridge().bridge}
		initialSurface="native-effect-manage"
		initialState={seeded}
		onClose={() => {}}
	/>);

	assert.match(markup, /role="dialog"/u);
	assert.match(markup, /aria-modal="true"/u);
	assert.match(markup, /role="tablist"/u);
	assert.doesNotMatch(markup, /native-effect-scan|Allow scanning|Admit folder/u);
	assert.match(markup, /aria-live="polite"/u, 'progress must be announced, not merely drawn');
	assert.doesNotMatch(markup, /System fixture folder|User fixture folder/u);

	assert.match(markup, /data-native-quarantine-clear="rescan"/u);
	assert.match(markup, /data-native-quarantine-clear="re-enable"/u);
	assert.match(markup, /Proof Gain/u);

	assert.doesNotMatch(markup, /Native audio and latency|Turn on native audio|data-native-audio/u);
});

test('the menu-opened surface mounts and unmounts one host, and nothing before it is opened', async () => {
	const rendered: unknown[] = [];
	const removed: string[] = [];
	let unmounted = 0;
	const container = {
		dataset: {} as Record<string, string>,
		remove: () => { removed.push('container'); },
	};
	const appended: unknown[] = [];
	const documentValue = {
		createElement: () => container,
		body: { append: (node: unknown) => { appended.push(node); } },
		querySelector: () => null,
	} as unknown as Document;
	const host = createSoundscaperNativeServicesSurfaceHost({
		bridge: fakeBridge().bridge,
		documentValue,
		createHostRoot: () => ({
			render: (node: unknown) => { rendered.push(node); },
			unmount: () => { unmounted += 1; },
		}),
	});

	assert.deepEqual(rendered, [], 'nothing is mounted until a menu entry asks for it');
	host.open('native-effect-manage');
	assert.equal(rendered.length, 1);
	host.open('native-effect-manage');
	assert.equal(rendered.length, 2, 'reopening reuses the one host rather than stacking dialogs');
	assert.equal(appended.length, 1, 'one container, however often the menu opens the surface');
	assert.equal(container.dataset.editorSurface, 'soundscaper-native-services');
	await host.dispose();
	assert.equal(unmounted, 1);
	assert.deepEqual(removed, ['container']);
});

test('the pathless host reconciles once per project state and releases its captured editor runtime', async () => {
	let restores = 0;
	let disposals = 0;
	const project = { nativePluginStates: [] as unknown[] };
	const controller = { project };
	const host = createSoundscaperNativeServicesSurfaceHost({
		bridge: fakeBridge().bridge,
		engine: {} as never,
		controller: controller as never,
		createRendererBridge: (() => ({
			bridge: fakeBridge().bridge,
			restoreProjectNativePlugins: async () => {
				restores += 1;
				return Object.freeze([]);
			},
			dispose: () => { disposals += 1; },
		})) as never,
	});

	await Promise.all([host.restoreProjectNativePlugins(), host.restoreProjectNativePlugins()]);
	await host.restoreProjectNativePlugins();
	assert.equal(restores, 1, 'menu rerenders must not reconcile an unchanged project twice');
	project.nativePluginStates.push({
		instanceId: 'p1', enabled: true, bypassed: false, continuity: 'live', latencySamples: 0,
		stateBody: { sha256: 'a'.repeat(64), byteLength: 1 },
	});
	await host.restoreProjectNativePlugins();
	assert.equal(restores, 2, 'a native-state revision must trigger reconciliation');
	await host.dispose();
	assert.equal(disposals, 1, 'unmount must release the renderer that captured this controller and engine');
});
