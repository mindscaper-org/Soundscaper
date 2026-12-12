/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { createApplicationMenuProductItems } from '../src/soundscaper/editor-application-menu-product-runtime.js';
import { SOUNDSCAPER_NATIVE_SERVICES_COPY } from '../src/common/i18n/editor-soundscaper-native-services-copy.ts';

test('the shipping Soundscaper menu includes the available Vamp analyzer for a selected range', () => {
	const item = menu(true, true).analyze.find((item: { id: string }) => item.id === 'native-analyzer-use');
	assert.ok(item, 'the selected-build alias must retain native analysis entries');
	assert.equal(item.disabled, false);
});

test('the shipping Vamp entry reports missing selection and missing analyzer runtime', () => {
	for (const [selection, runtime, reason] of [[false, true, 'Select a time range'], [true, false, 'runtime is unavailable']] as const) {
		const item = menu(selection, runtime).analyze.find((item: { id: string }) => item.id === 'native-analyzer-use');
		assert.ok(item);
		assert.equal(item.disabled, true);
		assert.ok('disabledReason' in item && typeof item.disabledReason === 'string' && item.disabledReason.includes(reason));
	}
});

test('the Analyze menu refuses a selection that extends past the audio timeline', () => {
	for (const durationFrames of [0, 32_000]) {
		const item = menu(true, true, durationFrames).analyze.find((item: { id: string }) => item.id === 'native-analyzer-use');
		assert.ok(item);
		assert.equal(item.disabled, true);
		assert.equal('onClick' in item, false);
	}
});

test('menu construction reads clip geometry only when Vamp selection can enable the entry', () => {
	for (const state of ['browser', 'unavailable', 'read-only', 'ready'] as const) {
		let clipReads = 0;
		const project = {
			sampleRate: 48_000, tracks: [], selection: { startFrame: 0, endFrame: 48_000, trackIds: [], clipIds: [] },
			get clips() { clipReads += 1; return []; },
		};
		const items = createApplicationMenuProductItems({
			productId: 'soundscaper', capabilities: {}, project, durationFrames: 48_000, editBlocked: false,
			snapshot: { readOnly: state === 'read-only' }, copy: SOUNDSCAPER_NATIVE_SERVICES_COPY,
			actions: state === 'browser' ? {} : { soundscaperNativeServices: analyzerRuntime(state !== 'unavailable') },
		});
		const entry = items.analyze.find((item: { id: string }) => item.id === 'native-analyzer-use');
		assert.equal(entry?.disabled, state === 'browser' ? undefined : state !== 'ready');
		assert.equal(clipReads > 0, state === 'ready', state);
	}
});

function menu(selection: boolean, runtime: boolean, durationFrames = 48_000) {
	return createApplicationMenuProductItems({ productId: 'soundscaper', capabilities: {},
		project: { sampleRate: 48_000, tracks: [], clips: [], selection: selection
			? { startFrame: 0, endFrame: 48_000, trackIds: [], clipIds: [] } : null },
		snapshot: {}, durationFrames, editBlocked: false, copy: SOUNDSCAPER_NATIVE_SERVICES_COPY,
		actions: { soundscaperNativeServices: analyzerRuntime(runtime) },
	});
}

function analyzerRuntime(available: boolean) {
	return { vampAnalyzerAvailable: available, open() {}, snapshot: {
		enabled: false, quarantined: false, payloadAvailable: true, payloadDetail: '',
		pluginEnabled: true, pluginQuarantined: false, pluginPayloadAvailable: true,
		pluginPayloadDetail: '', usableAudioBackends: [], enabledPluginFormats: ['vamp'],
	} };
}
