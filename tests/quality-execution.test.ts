/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { qualityExecution } from '../scripts/lib/quality-execution.ts';
import type { ModuleTestPlan } from '../scripts/lib/module-test-plan.ts';

const sample: ModuleTestPlan = { mode: 'focused', productGate: true, modules: ['soundscaper'],
	products: ['soundscaper', 'framescaper'], nodeTests: ['tests/unit.test.ts'], browserTests: ['tests/browser/sound.spec.ts'], reasons: [] };

test('focused matrices allocate work and require coverage from precisely those runners', () => {
	const run = qualityExecution(sample);
	assert.equal(run.node.length, 1);
	assert.deepEqual(run.browser, [1]);
	assert.deepEqual(run.firefox, [1]);
	assert.equal(run.gpu, false);
	assert.equal(run.native, false);
	assert.equal(run.dualOrigin, true);
	assert.equal(run.links, false);
	assert.deepEqual(run.profiles, [`${run.node[0]}.json`, 'browser-chromium-1.json']);
});

test('full qualification uses the bounded matrices and all integration and native checks', () => {
	const run = qualityExecution({ ...sample, mode: 'full', productGate: undefined });
	assert.equal(run.node.length, 5);
	assert.equal(run.browser.length, 3);
	assert.equal(run.firefox.length, 4);
	assert.ok(run.gpu && run.native && run.links && run.dualOrigin);
	assert.ok(run.profiles.includes('browser-chromium-lightscaper-gpu.json'));
});

test('no changes need no test jobs, while a changed product with no tests fails closed', () => {
	const empty = { ...sample, productGate: undefined, modules: [], products: [], nodeTests: [], browserTests: [] };
	assert.deepEqual(qualityExecution(empty).profiles, []);
	assert.throws(() => qualityExecution({ ...sample, nodeTests: [], browserTests: [] }), /no tests/u);
});

test('coverage admission requires every planned Node and Chromium profile and excludes stale evidence', async context => {
	const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	const { requireCoverageProfiles } = await import('../scripts/lib/quality-coverage-profiles.ts');
	const root = mkdtempSync(join(tmpdir(), 'quality-coverage-'));
	context.after(() => rmSync(root, { recursive: true, force: true }));
	writeFileSync(join(root, 'common-1.json'), '{"result":[]}');
	assert.throws(() => requireCoverageProfiles(root, sample), /missing.*browser-chromium-1/u);
	writeFileSync(join(root, 'browser-chromium-1.json'), '{"result":[]}');
	requireCoverageProfiles(root, sample);
	assert.throws(() => requireCoverageProfiles(root, sample, true), /missing.*desktop-runtime-fixture/u);
	writeFileSync(join(root, 'desktop-runtime-fixture.json'), '{"result":[]}');
	requireCoverageProfiles(root, sample, true);
	writeFileSync(join(root, 'common-2.json'), '{"result":[]}');
	assert.throws(() => requireCoverageProfiles(root, sample, true), /Unexpected.*common-2/u);
});
