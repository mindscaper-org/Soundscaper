/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { createAudacityXmlNode } from '../../src/common/editor/audacity-binary-xml.js';
import { SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE } from '../../src/common/editor/audacity-binary-xml-values.ts';

export function createAup4OpaqueNativeStateFixture(format: 'vst2' | 'vst3' = 'vst3') {
	const bytes = Uint8Array.of(1, 7, 128, 255);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const body = createAudacityXmlNode('body', [
		attribute('sha256', 'string', sha256),
		attribute('byte-length', 'long-long', bytes.byteLength),
	], [{ kind: 'blob', name: 'state', value: bytes }]);
	const instance = createAudacityXmlNode('instance', [
		attribute('instance-id', 'string', 'test-insert'),
		attribute('format', 'string', format),
		attribute('stable-plugin-id', 'string', 'com.example.test'),
		attribute('binary-sha256', 'string', 'ab'.repeat(32)),
		attribute('state-sha256', 'string', sha256),
		attribute('state-byte-length', 'long-long', bytes.byteLength),
		attribute('enabled', 'bool', true),
		attribute('bypassed', 'bool', false),
		attribute('continuity', 'string', 'live'),
		attribute('latency-samples', 'long-long', 0),
	]);
	const node = createAudacityXmlNode(SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE, [
		attribute('version', 'int', 1),
		attribute('instance-count', 'int', 1),
		attribute('body-count', 'int', 1),
		attribute('total-body-bytes', 'long-long', bytes.byteLength),
	], [{ kind: 'node', node: body }, { kind: 'node', node: instance }]);
	return { kind: 'node', node } as const;
}

function attribute(name: string, type: 'int' | 'long-long' | 'string' | 'bool', value: string | number | boolean) {
	return { kind: 'attribute', name, type, value } as const;
}
