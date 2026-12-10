/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { requireQualityWorkflowResults } from '../scripts/check-quality-workflow-results.ts';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

interface Step { id?: string; name: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string>; 'continue-on-error'?: boolean }
interface Job { needs?: string[] | string; if?: string; uses?: string; with?: Record<string, string>; outputs?: Record<string, string>; steps: Step[]; env?: Record<string, string> }
const require = createRequire(import.meta.url);
const { load } = require('js-yaml') as { load: (input: string) => {
	on: { push: { branches?: string[]; tags?: string[]; 'paths-ignore'?: string[] }; pull_request?: object; schedule: { cron: string }[];
		workflow_dispatch?: { inputs?: Record<string, { default?: boolean }> } };
	concurrency?: { group: string; 'cancel-in-progress': string };
	jobs: Record<string, Job>;
} };
const workflow = (name: string) => load(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));
const { on, jobs } = workflow('quality.yml');
const suites = workflow('quality-suites.yml').jobs;

test('direct pushes use verified branch history and force pushes select the distributed inventory', () => {
	assert.deepEqual(on.push.branches, ['main']);
	assert.ok(on.schedule.length);
	assert.ok(on.schedule.every(entry => !workflow('desktop-preview.yml').on.schedule.some(other => other.cron === entry.cron)),
		'full Quality and desktop qualification share the same 20 runners');
	const baseline = jobs.plan!.steps.find(step => step.id === 'baseline')!;
	assert.match(baseline.if!, /github\.event_name == 'push'.*github\.ref_type == 'branch'.*!github\.event\.forced/u);
	assert.equal(baseline.env!.SCAPE_PUSH_BEFORE, '${{ github.event.before }}');
	assert.equal(baseline.run, 'node scripts/quality-push-base.ts');
	const plan = jobs.plan!.steps.find(step => step.id === 'plan')!;
	assert.equal(plan.env!.SCAPE_PULL_REQUEST_BASE, '${{ github.event.pull_request.base.sha }}');
	assert.equal(plan.env!.SCAPE_QUALITY_BASES, '${{ steps.baseline.outputs.bases }}');
});

test('each top-level product workflow can be cancelled separately and admits only its own plan', () => {
	assert.equal(jobs.repository, undefined);
	const groups = new Set<string>();
	for (const product of PRODUCT_IDS) {
		const entry = workflow(`quality-${product}.yml`);
		assert.ok(entry.on.workflow_dispatch);
		if (product === 'soundscaper') {
			assert.deepEqual(entry.on.push, { ...on.push, branches: ['main'] });
			assert.deepEqual(entry.on.pull_request, on.pull_request);
		} else {
			assert.deepEqual(entry.on.push, { tags: on.push.tags }, 'only explicit release tags start these workflows automatically');
			assert.equal(entry.on.pull_request, undefined);
		}
		const gate = entry.jobs.qualify!;
		assert.equal(jobs[product], undefined);
		assert.equal(gate.uses, './.github/workflows/quality-product.yml');
		assert.equal(gate.with!.product, product);
		assert.equal(gate.needs, undefined);
		assert.match(entry.concurrency!.group, new RegExp(product, 'u'));
		groups.add(entry.concurrency!.group);
	}
	assert.equal(groups.size, PRODUCT_IDS.length);
	const product = workflow('quality-product.yml').jobs;
	assert.deepEqual(product.suite!.needs, 'plan');
	assert.equal(product.suite!.if, "needs.plan.outputs.selected == 'true'");
	assert.equal(product.suite!.with!.scope, '${{ inputs.product }}');
	assert.equal(product.suite!.with!.plan_run, '${{ needs.plan.outputs.run }}');
	assert.match(product.plan!.steps.find(step => step.id === 'find')!.run!, /find-plan/u);
	assert.equal(product.plan!.steps.find(step => step.name === 'Acknowledge the exact plan artifact')!.with!.name,
		'quality-scope-${{ steps.find.outputs.artifact }}-${{ inputs.product }}');
	assert.equal(jobs.shared!.uses, './.github/workflows/quality-suites.yml');

	const producer = suites.build!;
	const planning = producer.steps.findIndex(step => step.id === 'execution');
	assert.ok(planning >= 0 && planning < producer.steps.findIndex(step => step.name === 'Build the site'));
	assert.match(producer.steps[planning]!.run!, /\$SCAPE_QUALITY_SCOPE\.json.*\.wrangler\/module-plan\.json/u);
	const artifact = producer.steps.find(step => step.name === 'Upload the revision-bound module plan')!.with!.name;
	assert.equal(artifact, 'quality-module-plan-${{ inputs.scope }}-${{ github.sha }}');
	for (const id of ['tests', 'browser', 'firefox', 'coverage']) {
		const job = suites[id]!;
		assert.equal(job.env!.SCAPE_MODULE_PLAN, '.wrangler/module-plan.json');
		assert.equal(job.steps.find(step => step.name === 'Download the revision-bound module plan')!.with!.name, artifact);
	}
	const coverage = suites.coverage!;
	const validation = coverage.steps.findIndex(step => step.name === 'Require every planned prerequisite to succeed');
	assert.ok(validation >= 0 && validation < coverage.steps.findIndex(step => step.name === "Download every shard's coverage"));
	assert.equal(coverage.steps[validation]!.env!.SCAPE_QUALITY_RESULTS, '${{ toJSON(needs) }}');
	assert.equal(coverage.steps.find(step => step.name === "Download every shard's coverage")!.with!.pattern,
		'coverage-shard-${{ inputs.scope }}-*');
});

test('only releases and full manual Quality runs enable all product scopes', () => {
	assert.equal(on.workflow_dispatch?.inputs?.qualify_all_products?.default, true);
	const plan = jobs.plan!.steps.find(step => step.id === 'plan')!;
	const expression = plan.env!.SCAPE_QUALITY_FULL_PRODUCT_CI!.replace(/^\$\{\{\s*(.*?)\s*\}\}$/u, '$1');
	for (const [event, ref, qualify, expected] of [
		['push', 'branch', false, false], ['pull_request', 'branch', false, false], ['schedule', 'branch', false, false],
		['push', 'tag', false, true], ['workflow_dispatch', 'branch', true, true], ['workflow_dispatch', 'branch', false, false],
	]) {
		assert.equal(runInNewContext(expression, { github: { event_name: event, ref_type: ref }, inputs: { qualify_all_products: qualify } }), expected);
	}
	assert.match(jobs.shared!.with!.scope, /needs\.plan\.outputs\.shared == 'true'/u);
	assert.match(jobs['product-evidence']!.if!, /needs\.plan\.outputs\.shared == 'false'/u);
});

test('the coverage summary requires the shared results and checks separately completed product runs', () => {
	assert.equal(jobs.coverage!.if, "!cancelled() && needs.plan.outputs.equivalent_pr == ''");
	assert.deepEqual(jobs.coverage!.needs, ['plan', 'shared', 'dispatch', 'product-fallback']);
	const success = { result: 'success' };
	const skipped = { result: 'skipped' };
	const result = { plan: { ...success, outputs: { combined: 'false', products: '["soundscaper","lightscaper"]' } },
		shared: success, dispatch: skipped, 'product-fallback': skipped };
	requireQualityWorkflowResults(result, 'push', 'refs/heads/main');
	const planned = (launch: string) => ({ ...result, plan: { ...result.plan, outputs: { ...result.plan.outputs, launch } } });
	requireQualityWorkflowResults({ ...planned('dispatch'), dispatch: success }, 'push', 'refs/heads/next');
	requireQualityWorkflowResults({ ...planned('local'), 'product-fallback': success }, 'push', 'refs/heads/next');
	requireQualityWorkflowResults({ ...planned('dispatch'), dispatch: success }, 'workflow_dispatch', 'refs/heads/main');
	assert.throws(() => requireQualityWorkflowResults({ ...result, shared: { result: 'failure' } }, 'push', 'refs/heads/main'), /shared/u);
	assert.throws(() => requireQualityWorkflowResults(planned('dispatch'), 'schedule', 'refs/heads/main'), /dispatch/u);
	assert.throws(() => requireQualityWorkflowResults(planned('local'), 'push', 'refs/heads/next'), /product-fallback/u);
	assert.throws(() => requireQualityWorkflowResults({ ...result, plan: skipped }, 'push', 'refs/heads/main'), /planning/u);

	assert.match(jobs.coverage!.steps.find(step => step.id === 'products')!.run!, /wait-products/u);
	for (const scope of ['shared', ...PRODUCT_IDS]) {
		const download = jobs.coverage!.steps.find(step => step.with?.pattern === `coverage-shard-${scope}-*`)!;
		assert.equal(download.with!.path, `coverage/distributed/${scope}`);
		if (scope !== 'shared') assert.equal(download.with!['run-id'], '${{ steps.products.outputs.' + scope + ' || github.run_id }}');
	}
	assert.ok(jobs.coverage!.steps.some(step => step.run === 'node scripts/quality-combined-coverage.ts'));
});

test('selected tests run after a successful product build despite skipped shared ancestors', () => {
	for (const [id, output, selected, empty] of [
		['tests', 'node', '["common-1"]', '[]'],
		['browser', 'browser', '[1]', '[]'],
		['firefox', 'firefox', '[1]', '[]'],
		['browser-lightscaper-gpu', 'gpu', 'true', 'false'],
	] as const) {
		const job = suites[id]!;
		assert.equal(job.needs, 'build');
		const expression = job.if!.replace(/^\$\{\{\s*(.*?)\s*\}\}$/u, '$1');
		assert.match(expression, /!cancelled\(\)/u, `${id} must override GitHub's implicit ancestral success check`);
		const runs = (result: string, value: string, cancelled: boolean): unknown => runInNewContext(`(${expression})`, {
			needs: { build: { result, outputs: { [output]: value } } }, cancelled: () => cancelled,
		});
		assert.equal(runs('success', selected, false), true);
		assert.equal(runs('success', empty, false), false);
		assert.equal(runs('failure', selected, false), false);
		assert.equal(runs('skipped', '', false), false);
		assert.equal(runs('success', selected, true), false);
	}
});

test('a failed coordinator artifact download retries the same immutable plan before scope admission', () => {
	const steps = workflow('quality-product.yml').jobs.plan!.steps;
	const download = steps.find(step => step.id === 'download')!;
	assert.equal(download['continue-on-error'], true);
	const retry = steps.find(step => step.name === 'Retry downloading the same Quality plan')!;
	assert.equal(retry.if, "steps.download.outcome == 'failure'");
	assert.equal(retry.uses, download.uses);
	assert.deepEqual(retry.with, download.with);
	assert.ok(steps.indexOf(retry) < steps.findIndex(step => step.id === 'selection'));
});

test('only scheduled and manual coordinator runs dispatch selected product workflows', () => {
	const plan = jobs.plan!.steps.find(step => step.id === 'plan')!;
	assert.equal(plan.env!.SCAPE_CAN_DEFER_TO_PR, undefined);
	const launch = jobs.plan!.steps.find(step => step.id === 'launch')!;
	assert.match(launch.if!, /steps\.plan\.outputs\.products != '\[\]'/u);
	assert.match(launch.if!, /github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/u);
	assert.doesNotMatch(launch.if!, /github\.event_name == 'push'/u);
	assert.equal(jobs.dispatch!.if, "needs.plan.outputs.launch == 'dispatch'");
	assert.equal(jobs['product-fallback']!.if, "needs.plan.outputs.launch == 'local'");
	assert.equal(jobs['product-fallback']!.uses, './.github/workflows/quality-suites.yml');
});
