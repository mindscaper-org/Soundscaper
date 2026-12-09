/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { enforceProductBundleBoundaries } from '../scripts/lib/check-module-product-bundle.ts';
import { parseModulePolicy } from '../scripts/lib/module-policy.ts';

const policy = parseModulePolicy({ schemaVersion: 1, modules: [
	{ id: 'soundscaper', sourcePrefixes: ['src/soundscaper/'] },
	{ id: 'framescaper', sourcePrefixes: ['src/framescaper/'] },
	{ id: 'lightscaper', sourcePrefixes: ['src/lightscaper/', 'src/common/editor/ui/lightscaper/'] },
	{ id: 'motionscaper', sourcePrefixes: ['src/motionscaper/'] },
] });

const approved = 'src/framescaper/photo-handoff.ts';
const lightPanel = 'src/common/editor/ui/lightscaper/Library.tsx';
const motionPrivate = 'src/motionscaper/scene.ts';

function slot(moduleId: string) {
	return { type: 'chunk' as const, fileName: 'assets/lazy.js', modules: { [moduleId]: {} } };
}

void test('the output hook checks every lazy chunk using the canonical owner, including product UI under common', () => {
	for (const product of ['soundscaper', 'framescaper', 'lightscaper', 'motionscaper'] as const) {
		const plugin = enforceProductBundleBoundaries('/checkout', policy, product, [], 'renderer');
		const run = plugin.generateBundle.handler;
		assert.doesNotThrow(() => run({}, { own: slot(`/checkout/src/${product}/bootstrap.ts`) }));
		const path = product === 'lightscaper' ? motionPrivate : lightPanel;
		assert.throws(() => run({}, { lazy: slot(`/checkout/${path}?commonjs-proxy`) }), {
			message: `${product} renderer chunk assets/lazy.js contains unapproved peer module ${path}.`,
		});
	}
});

void test('renderer exceptions are path-specific and do not admit peer code in a worker', () => {
	const renderer = enforceProductBundleBoundaries('C:\\checkout', policy, 'lightscaper', [approved], 'renderer');
	assert.doesNotThrow(() => renderer.generateBundle.handler({}, { lazy: slot('C:\\checkout\\src\\framescaper\\photo-handoff.ts?raw') }));
	assert.throws(() => renderer.generateBundle.handler({}, { lazy: slot('C:/checkout/src/framescaper/nested/photo-handoff.ts') }), /unapproved peer module/u);
	const worker = enforceProductBundleBoundaries('C:\\checkout', policy, 'lightscaper', [], 'worker');
	assert.throws(() => worker.generateBundle.handler({}, { lazy: slot(`C:/checkout/${approved}`) }), /lightscaper worker chunk/u);
});
