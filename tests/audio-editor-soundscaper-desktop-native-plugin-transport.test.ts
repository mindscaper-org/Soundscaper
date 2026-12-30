/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { digestBytes } from '../src/common/media/bytes.ts';
import {
	SOUNDSCAPER_DESKTOP_NATIVE_PLUGIN_STATE_MAXIMUM_BYTES_V1,
	validateSoundscaperNativePluginStateBodyDescriptorV1,
	validateSoundscaperNativePluginStateBodyRecordV1,
	validateSoundscaperNativePluginStateBytesV1,
	validateSoundscaperPersistedNativePluginStateBodyV1,
} from '../src/soundscaper/desktop-native-plugin-state-transport-v1.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

const bytes = Uint8Array.of(3, 1, 4, 1);
const sha256 = digestBytes(bytes);
const descriptor = Object.freeze({
	kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: bytes.byteLength, sha256,
});

test('native plug-in state replies must preserve authored bytes, extent and content address', () => {
	const modified = Uint8Array.of(3, 1, 4, 2);
	const modifiedDigest = digestBytes(modified);
	const otherContent = { ...descriptor, bodyId: `native-plugin-state:${modifiedDigest}`, sha256: modifiedDigest };
	assert.throws(() => validateSoundscaperPersistedNativePluginStateBodyV1(otherContent, bytes), /another content identity/u);
	assert.throws(() => validateSoundscaperNativePluginStateBodyRecordV1({ ...descriptor, bytes: modified }), /length or digest/u);
	assert.throws(() => validateSoundscaperNativePluginStateBodyDescriptorV1({ ...descriptor, sha256: modifiedDigest }), /descriptor identity changed/u);
	assert.throws(() => validateSoundscaperNativePluginStateBodyDescriptorV1({ ...descriptor, byteLength: -1 }), /byte length is invalid/u);
	assert.throws(() => validateSoundscaperNativePluginStateBytesV1(new Uint8Array(SOUNDSCAPER_DESKTOP_NATIVE_PLUGIN_STATE_MAXIMUM_BYTES_V1 + 1)), /16 MiB byte ceiling/u);

	const received = validateSoundscaperNativePluginStateBodyRecordV1({ ...descriptor, bytes });
	assert.deepEqual(received.bytes, bytes);
	received.bytes[0] = 9;
	assert.equal(bytes[0], 3, 'a state receiver cannot mutate the admitted transport buffer');
});

test('native plug-in state descriptor validation rejects behavior and extra fields', () => {
	const accessor = { ...descriptor, get sha256(): string { throw new Error('Transport validation must never read a getter.'); } };
	assert.throws(() => validateSoundscaperNativePluginStateBodyDescriptorV1(accessor), /own data property/u);
	assert.throws(() => validateSoundscaperNativePluginStateBodyDescriptorV1({ ...descriptor, nativePath: 'local' }), /unsupported fields/u);
	assert.throws(() => validateSoundscaperNativePluginStateBodyDescriptorV1(null), /plain record/u);
});

test('native persistence replies borrow only buffers created by the transport snapshot', (context) => {
	const known = validateSoundscaperNativePluginStateBytesV1(bytes);
	const unowned = Uint8Array.from(known);
	const shared = new Uint8Array(new SharedArrayBuffer(bytes.byteLength));
	shared.set(bytes);
	const property = Object.getOwnPropertyDescriptor(Uint8Array, 'from');
	const from = Uint8Array.from;
	const copies: unknown[] = [];
	Object.defineProperty(Uint8Array, 'from', {
		configurable: true, writable: true,
		value: function observedCopy(this: Uint8ArrayConstructor, ...args: unknown[]): unknown {
			copies.push(args[0]);
			return Reflect.apply(from, this, args) as unknown;
		},
	});
	context.after(() => {
		restoreTestProperty(Uint8Array, 'from', property);
	});
	assert.deepEqual(validateSoundscaperPersistedNativePluginStateBodyV1(descriptor, known), descriptor);
	assert.deepEqual(validateSoundscaperPersistedNativePluginStateBodyV1(descriptor, unowned), descriptor);
	assert.throws(() => validateSoundscaperPersistedNativePluginStateBodyV1(descriptor, shared), /ordinary Uint8Array/u);
	known[0] = 0xff;
	assert.throws(() => validateSoundscaperPersistedNativePluginStateBodyV1(descriptor, known), /another content identity/u);
	assert.deepEqual(copies, [unowned]);
});
