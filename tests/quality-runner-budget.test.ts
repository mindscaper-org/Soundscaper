/* SPDX-License-Identifier: AGPL-3.0-only */

import { fullQualityMatrices } from './helpers/full-quality-matrices.ts';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { RepositoryModulePlan } from '../scripts/lib/check-module-repository.ts';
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

test('repository qualification leaves room for its paired Pages deployment', () => {
	const total = Object.values(jobs).reduce((sum, job) => sum + jobCount(job), 0);
	assert.ok(total + 1 <= 25, `repository qualification and deployment schedule ${total + 1} jobs`);
});

test('Quality leaves one of the organization’s 20 runner slots available', () => {
	const entries = Object.entries(jobs);
	const dependencies = new Map(entries.map(([id, job]) => [id, ancestors(job)]));
	let peak = 0;

	// Jobs related through needs cannot overlap. Find the heaviest set of
	// unrelated jobs, counting each matrix leg as a separate runner.
	function visit(index: number, active: string[], runners: number): void {
		if (index === entries.length) {
			peak = Math.max(peak, runners);
			return;
		}
		visit(index + 1, active, runners);
		const [id, job] = entries[index];
		if (active.some(other => dependencies.get(id)?.has(other) || dependencies.get(other)?.has(id))) return;
		const count = Math.min(jobCount(job), job.strategy?.['max-parallel'] ?? Infinity);
		visit(index + 1, [...active, id], runners + count);
	}

	visit(0, [], 0);
	assert.ok(peak <= 19, `Quality can occupy ${peak} runners at once, exceeding its 19-slot budget`);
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
		runners += run.node.length + 2 * run.browser.length + run.firefox.length + Number(run.gpu);
	}
	assert.equal(bounded.size, PRODUCT_IDS.length);
	assert.ok(runners <= 19, `product qualification can occupy ${runners} runners`);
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

function ancestors(job: WorkflowJob): Set<string> {
	const needs = job.needs === undefined ? [] : typeof job.needs === 'string' ? [job.needs] : job.needs;
	return new Set(needs.flatMap(id => [id, ...ancestors(jobs[id])]));
}
