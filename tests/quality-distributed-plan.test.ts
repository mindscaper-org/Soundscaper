/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { RepositoryModulePlan } from '../scripts/lib/check-module-repository.ts';
import { parseModulePolicy } from '../scripts/lib/module-policy.ts';
import { buildModuleTestSuites } from '../scripts/lib/module-test-suites.ts';
import { distributeQualityPlan } from '../scripts/lib/quality-distributed-plan.ts';
import { qualityExecution } from '../scripts/lib/quality-execution.ts';

test('a broad change assigns every ordinary test once and keeps special qualification in shared', () => {
	const policy = parseModulePolicy({ schemaVersion: 1, modules: ['soundscaper', 'framescaper', 'lightscaper', 'motionscaper'].map(id => ({
		id, sourcePrefixes: [`src/${id}/`], products: [id], nodeTests: [`tests/${id}.test.ts`],
	})), browserTests: [
		{ files: ['tests/browser/light.spec.ts'], modules: ['lightscaper'], products: ['lightscaper'] },
		{ files: ['tests/browser/integration.spec.ts'], modules: ['framescaper', 'motionscaper'], products: ['framescaper', 'motionscaper'] },
	] });
	const nodeTests = ['tests/soundscaper.test.ts', 'tests/framescaper.test.ts', 'tests/lightscaper.test.ts', 'tests/motionscaper.test.ts', 'tests/shared.test.ts'];
	const browserTests = ['tests/browser/light.spec.ts', 'tests/browser/integration.spec.ts', 'tests/browser/unknown.spec.ts', 'tests/browser/motionscaper-linked-editors.spec.ts'];
	const plan: RepositoryModulePlan = { mode: 'full', nodeTests, browserTests, products: policy.modules.flatMap(module => module.products),
		modules: policy.modules.map(module => module.id), reasons: [], revision: 'head', comparisonRevision: null, schemaVersion: 1, sourceFingerprint: 'fingerprint' };
	const snapshot = new Map([...nodeTests, ...browserTests].map(file => [file, '']));
	const plans = distributeQualityPlan(plan, policy, buildModuleTestSuites({ policy, snapshot, nodeTests, browserTests }));
	assert.deepEqual([...plans.keys()].sort(), ['framescaper', 'lightscaper', 'motionscaper', 'shared', 'soundscaper']);
	assert.deepEqual([...plans.values()].flatMap(scope => scope.nodeTests).sort(), [...nodeTests].sort());
	assert.deepEqual([...plans.values()].flatMap(scope => scope.browserTests).sort(), browserTests.filter(file => !file.includes('linked-editors')).sort());
	assert.deepEqual(plans.get('lightscaper')?.browserTests, ['tests/browser/light.spec.ts']);
	assert.deepEqual(plans.get('framescaper')?.browserTests, ['tests/browser/integration.spec.ts']);
	assert.deepEqual(plans.get('framescaper')?.products, ['framescaper', 'motionscaper']);
	assert.deepEqual(plans.get('shared')?.browserTests, ['tests/browser/unknown.spec.ts']);
	const shared = qualityExecution(plans.get('shared')!);
	assert.ok(shared.native && shared.gpu && shared.dualOrigin && shared.links);
	for (const [id, scope] of plans) {
		assert.equal(scope.mode, 'focused');
		if (id !== 'shared') {
			const run = qualityExecution(scope);
			assert.ok(!(run.native || run.gpu || run.dualOrigin || run.links));
		}
	}
});

test('ordinary timeline browser tests have a product owner during combined qualification', () => {
	const policy = parseModulePolicy(JSON.parse(readFileSync(new URL('../config/module-policy.json', import.meta.url), 'utf8')));
	const file = 'tests/browser/audio-editor-clip-spreadsheet.spec.js';
	const plan: RepositoryModulePlan = { mode: 'full', nodeTests: [], browserTests: [file], products: [], modules: [], reasons: [],
		revision: 'head', comparisonRevision: null, schemaVersion: 1, sourceFingerprint: 'fingerprint' };
	const scopes = distributeQualityPlan(plan, policy, []);
	assert.deepEqual(scopes.get('soundscaper')?.browserTests, [file]);
	assert.deepEqual(scopes.get('soundscaper')?.products, ['soundscaper', 'framescaper']);
	assert.deepEqual(scopes.get('shared')?.browserTests, []);
	assert.deepEqual(qualityExecution(scopes.get('shared')!).browserProjects, ['chromium']);
	assert.deepEqual(qualityExecution(scopes.get('soundscaper')!).browserProjects, ['chromium', 'webkit']);
});

test('ordinary CI prepares the peer origins used by cross-product browser fixtures', () => {
	const policy = parseModulePolicy(JSON.parse(readFileSync(new URL('../config/module-policy.json', import.meta.url), 'utf8')));
	const fixtures = new Map([
		['soundscaper-native-services-menu.spec.js', ['soundscaper', 'framescaper']],
		['framescaper-native-services-menu.spec.js', ['soundscaper', 'framescaper']],
		['framescaper-next-vtt-block-identifiers.spec.js', ['soundscaper', 'framescaper']],
		['framescaper-video-composition.spec.js', ['soundscaper', 'framescaper']],
		['lightscaper-opfs-cross-worker-read.spec.js', ['lightscaper', 'framescaper']],
	]);
	for (const [name, products] of fixtures) {
		const file = `tests/browser/${name}`;
		const plan: RepositoryModulePlan = { mode: 'full', nodeTests: [], browserTests: [file], products: [], modules: [], reasons: [],
			revision: 'head', comparisonRevision: null, schemaVersion: 1, sourceFingerprint: 'fingerprint' };
		const scopes = distributeQualityPlan(plan, policy, []);
		const scope = [...scopes.values()].find(candidate => candidate.browserTests.includes(file));
		assert.ok(products.every(id => scope?.products.includes(id)), `${name} needs ${products.join(' and ')}`);
	}
});
