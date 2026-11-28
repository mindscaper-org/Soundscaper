/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access } from 'node:fs/promises';
import test from 'node:test';

import {
	audacityXmlChildren,
	createAudacityXmlNode,
	decodeAudacityBinaryXml,
	encodeAudacityBinaryXml,
} from '../src/common/editor/audacity-binary-xml.js';
import { SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE } from '../src/common/editor/audacity-binary-xml-values.ts';
import { decodeAup4ProjectTree } from '../src/common/editor/aup4-conversion.js';
import { createAup4ProjectTree } from '../src/common/editor/aup4-profile.js';
import { fitAudacityOpaqueBinary } from '../src/common/editor/controller/document/internal/native-project/audacity-import-opaque-budget.ts';
import { createAup4OpaqueNativeStateFixture } from './helpers/aup4-opaque-native-state-fixture.ts';

const xmlChildren = audacityXmlChildren as unknown as (
	node: unknown, name?: string,
) => readonly { readonly name: string }[];

test('the retired AUP4 native-state adapter is absent', async () => {
	const source = new URL('../src/soundscaper/editor-native-plugin-state-aup4.ts', import.meta.url);
	await assert.rejects(access(source), { code: 'ENOENT' });
});

test('the browser fixture keeps its authored native-state XML bytes', () => {
	const project = createAudacityXmlNode('project', [], [createAup4OpaqueNativeStateFixture()]);
	const { dictionary, document } = encodeAudacityBinaryXml(project);
	// Capture both hashes from the original browser fixture's XML before replacing its producer.
	assert.equal(createHash('sha256').update(dictionary).digest('hex'),
		'a24b7cfefcd0225aec03e1af7832abec7136cf62b5b5c14d6faac9773946a7b9');
	assert.equal(createHash('sha256').update(document).digest('hex'),
		'cc9e5101076abcd37660b2c4a1d1c7d34ade6741273f53d6a0098ddeb9e937b4');
});

for (const format of ['vst3', 'vst2'] as const) {
	test(`AUP4 import and export preserve opaque ${format} state and its position beside the master rack`, async () => {
		const extension = createAup4OpaqueNativeStateFixture(format);
		const tree = createAudacityXmlNode('project', [
			{ kind: 'attribute', name: 'version', type: 'string', value: '2.0.0' },
			{ kind: 'attribute', name: 'audacityversion', type: 'string', value: '4.0.0' },
		], [extension, { kind: 'node', node: createAudacityXmlNode('effects') }]);
		const { dictionary, document } = encodeAudacityBinaryXml(tree);
		const { root } = decodeAudacityBinaryXml(dictionary, document);
		const decoded = await decodeAup4ProjectTree(root, () => null);
		const { project, omission } = fitAudacityOpaqueBinary(decoded.project);

		assert.equal(omission, null);
		const exported = createAup4ProjectTree(project);
		const originalState = xmlChildren(root, SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE);
		assert.equal(originalState.length, 1);
		assert.deepEqual(xmlChildren(exported, SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE), originalState);

		const exportedOrder = xmlChildren(exported).map(node => node.name);
		const stateIndex = exportedOrder.indexOf(SOUNDSCAPER_AUP4_NATIVE_PLUGIN_STATE_NODE);
		const effectsIndex = exportedOrder.indexOf('effects');
		assert.ok(stateIndex >= 0 && effectsIndex > stateIndex);
	});
}
