/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';

import { findPlatformDeliveryPreset } from '../src/common/editor/platform-delivery-presets.ts';

test('the retired native delivery target adapter is absent', async () => {
	const source = new URL('../src/framescaper/delivery-native-target-execution-v1.ts', import.meta.url);
	await assert.rejects(access(source), { code: 'ENOENT' });
});

test('the platform catalog resolves distinct native ProRes targets to their exact profiles', () => {
	assert.equal(findPlatformDeliveryPreset('no-such-target'), null);
	const mezzanine = findPlatformDeliveryPreset('native-mezzanine-prores')?.execution;
	assert.equal(mezzanine?.kind, 'native-media-v15');
	assert.equal(mezzanine.profileId, 'encode-mov-prores-422-hq');
	const alpha = findPlatformDeliveryPreset('native-alpha-mezzanine')?.execution;
	assert.equal(alpha?.kind, 'native-media-v15');
	assert.equal(alpha.profileId, 'encode-mov-prores-4444');
});
