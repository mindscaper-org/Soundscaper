/* SPDX-License-Identifier: AGPL-3.0-only */

import { fullQualityMatrices } from './helpers/full-quality-matrices.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { RepositoryModulePlan } from '../scripts/lib/check-module-repository.ts';
import { distributeQualityPlan } from '../scripts/lib/quality-distributed-plan.ts';
import { parseModulePolicy } from '../scripts/lib/module-policy.ts';
import { buildModuleTestSuites } from '../scripts/lib/module-test-suites.ts';
import { qualityExecution } from '../scripts/lib/quality-execution.ts';
import { boundProductQualityRunners } from '../scripts/plan-quality-workflow.ts';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

interface WorkflowJob {
	needs?: string | string[];
	strategy?: { matrix: Record<string, unknown[]>; 'max-parallel'?: number };
	'timeout-minutes': number;
	steps: { name?: string; 'timeout-minutes'?: number }[];
}

const require = createRequire(import.meta.url);
const { load } = require('js-yaml') as { load: (source: string) => { jobs: Record<string, WorkflowJob> } };
const { jobs } = load(fullQualityMatrices(await readFile(new URL('../.github/workflows/quality-suites.yml', import.meta.url), 'utf8')));

function jobCount(job: WorkflowJob): number {
	const matrix = job.strategy?.matrix ?? {};
	assert.ok(!('include' in matrix) && !('exclude' in matrix), 'account for matrix overrides before changing the runner budget');
	return Object.values(matrix).reduce((total, axis) => total * axis.length, 1);
}

test('shared qualification and four product workflows fit in 19 concurrent test runners', () => {
	const modules = PRODUCT_IDS.map(id => ({
		id, sourcePrefixes: [`src/${id}/`], nodeTests: [`tests/${id}-*.test.ts`], products: [id],
	}));
	const browserTests = PRODUCT_IDS.map(id => ({
		files: [`tests/browser/${id}-*.spec.ts`], modules: [id], products: [id],
	}));
	const policy = parseModulePolicy({ schemaVersion: 1, modules, browserTests });
	const scopes = [...PRODUCT_IDS, 'shared'];
	const node = scopes.flatMap(id => Array.from({ length: 1_500 }, (_, index) => `tests/${id}-${index}.test.ts`));
	const browser = scopes.flatMap(id => Array.from({ length: 600 }, (_, index) => `tests/browser/${id}-${index}.spec.ts`));
	const plan: RepositoryModulePlan = {
		schemaVersion: 1, revision: 'head', comparisonRevision: null, sourceFingerprint: 'fingerprint',
		mode: 'full', modules: PRODUCT_IDS, products: PRODUCT_IDS, reasons: [], nodeTests: node, browserTests: browser,
	};
	const snapshot = new Map([...node, ...browser].map(file => [file, '']));
	const plans = distributeQualityPlan(plan, policy, buildModuleTestSuites({ policy, snapshot, nodeTests: node, browserTests: browser }));
	assert.equal(plans.size, 5);
	assert.equal(plans.get('shared')?.qualityPartition, 'shared');
	assert.deepEqual(qualityExecution(plans.get('soundscaper')!).firefox, [1, 2, 3, 4, 5, 6]);
	assert.deepEqual(jobs['native-platform-compile'].needs, ['build', 'lint', 'typecheck', 'audits', 'tests', 'browser', 'firefox', 'browser-lightscaper-gpu']);
	let peak = 0;
	for (const scope of plans.values()) {
		const run = qualityExecution(scope);
		assert.ok(run.node.length && run.browser.length && run.firefox.length);
		const firefoxRunners = Math.min(run.firefox.length, jobs.firefox.strategy?.['max-parallel'] ?? Infinity);
		peak += Math.max(run.node.length + run.browserParallel + firefoxRunners + Number(run.gpu),
			run.native ? jobCount(jobs['native-platform-compile']) : 1);
	}
	assert.ok(peak <= 19, `distributed test qualification can occupy ${peak} runners`);
});
test('four independent products retain all engines within the 19-runner cap', () => {
	const plans = new Map<string, RepositoryModulePlan>(PRODUCT_IDS.map(id => [id, {
		schemaVersion: 1, revision: 'head', comparisonRevision: 'base', sourceFingerprint: 'fingerprint',
		mode: 'focused', productGate: true, modules: [id], products: [id], reasons: [],
		nodeTests: Array.from({ length: 1_500 }, (_, index) => `tests/${id}-${index}.test.ts`),
		browserTests: Array.from({ length: 400 }, (_, index) => `tests/browser/${id}-${index}.spec.ts`),
	}]));
	const bounded = boundProductQualityRunners(plans);
	let runners = 0;
	for (const [id, plan] of bounded) {
		const run = qualityExecution(plan);
		assert.ok(run.node.length && run.browser.length && run.firefox.length, id);
		assert.deepEqual(plan.nodeTests, plans.get(id)?.nodeTests);
		assert.deepEqual(plan.browserTests, plans.get(id)?.browserTests);
		runners += run.node.length + run.browserParallel + run.firefox.length + Number(run.gpu);
	}
	assert.equal(bounded.size, PRODUCT_IDS.length);
	assert.ok(runners + 3 <= 19, `product qualification and shared static checks can occupy ${runners + 3} runners`);
});

test('consolidated browser jobs retain the previous aggregate test budget and Firefox setup time', () => {
	const browser = jobs.browser;
	const firefox = jobs.firefox;
	const browserTests = browser.steps.find(step => step.name === 'Run browser workflows against the existing build');
	const firefoxTests = firefox.steps.find(step => step.name === 'Run Firefox workflows against the existing build');
	assert.ok(browserTests);
	assert.ok(firefoxTests?.['timeout-minutes']);
	for (const [job, step] of [[browser, browserTests], [firefox, firefoxTests]] as const) {
		const minutes = Math.min(job['timeout-minutes'], step['timeout-minutes'] ?? job['timeout-minutes']);
		const shards = job.strategy?.matrix.shard.length ?? 1;
		assert.ok(shards * minutes >= 12 * 60, `${shards} browser shards need more than ${minutes} effective minutes each`);
	}
	assert.ok(firefox['timeout-minutes'] >= firefoxTests['timeout-minutes'] + 30,
		'Firefox installation time must remain separate from its test deadline');
});
