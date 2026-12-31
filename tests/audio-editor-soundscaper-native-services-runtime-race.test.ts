/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type {
	NativePluginRegistryView, SoundscaperNativeServicesBridge,
} from '../src/common/editor/ui/soundscaper-native-services-bridge.ts';
import { createSoundscaperNativeServicesDialogRuntime } from '../src/common/editor/ui/soundscaper-native-services-dialog-runtime.ts';
import { deferredResolution as deferred } from './helpers/async-test-control.ts';

test('Plugin Manager reads updated installations after a pending refresh finishes', async () => {
	const previous = deferred<NativePluginRegistryView>();
	const current: NativePluginRegistryView = { entries: [{
		entryId: 'gain', format: 'vst3', name: 'Gain', vendor: 'Fixture',
		eligible: true, ineligibleReason: null, installations: [],
	}] };
	let reads = 0;
	const bridge = {
		nativeAudioHelperAvailability: () => Promise.resolve({
			enabled: false, quarantined: false,
			payload: { status: 'available', reason: null, detail: '' }, backends: [],
		}),
		nativePluginAvailability: () => Promise.resolve({
			enabled: true, quarantined: false, payload: { status: 'available', reason: null }, formats: [],
			consent: { scanningEnabled: true, formats: [] },
			quarantine: { loaded: true, degraded: false, records: [], pendingFaults: 0 },
		}),
		listNativePlugins: () => ++reads === 1 ? previous.promise : Promise.resolve(current),
	} satisfies Pick<SoundscaperNativeServicesBridge,
		'nativeAudioHelperAvailability' | 'nativePluginAvailability' | 'listNativePlugins'>;
	const runtime = createSoundscaperNativeServicesDialogRuntime(bridge as SoundscaperNativeServicesBridge);

	const first = runtime.perform({ type: 'refresh' });
	// Scan completion refreshes the manager even when its opening read is pending.
	const second = runtime.perform({ type: 'refresh' });
	assert.equal(reads, 1);
	previous.resolve({ entries: [] });
	assert.deepEqual((await first).registry?.entries, []);
	assert.deepEqual((await second).registry, current);
	assert.equal(reads, 2);
});
