/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { requireQualityWorkflowResults } from '../scripts/check-quality-workflow-results.ts';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

interface Step { id?: string; name: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> }
interface Job { needs?: string[] | string; if?: string; uses?: string; with?: Record<string, string>; outputs?: Record<string, string>; steps: Step[] }
const require = createRequire(import.meta.url);
const { load } = require('js-yaml') as { load: (input: string) => {
	on: { push: { branches: string[] }; schedule: { cron: string }[] }; jobs: Record<string, Job>;
} };
const workflow = (name: string) => load(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));
const { on, jobs } = workflow('quality.yml');
const suites = workflow('quality-suites.yml').jobs;

test('direct pushes use verified branch history and force pushes take the full fallback', () => {
	assert.deepEqual(on.push.branches, ['main', 'next']);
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

test('each product waits for shared checks and consumes only its own revision-bound plan and artifacts', () => {
	for (const product of PRODUCT_IDS) {
		const gate = jobs[product]!;
		assert.deepEqual(gate.needs, ['plan', 'shared']);
		assert.equal(gate.uses, './.github/workflows/quality-suites.yml');
		assert.equal(gate.with!.scope, product);
		assert.equal(gate.if, `contains(fromJSON(needs.plan.outputs.products), '${product}')`);
	}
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

test('the repository summary fails closed when any selected suite fails or goes missing', () => {
	assert.equal(jobs.coverage!.if, "always() && needs.plan.outputs.equivalent_pr == ''");
	assert.deepEqual(jobs.coverage!.needs, ['plan', 'repository', 'shared', 'soundscaper', 'framescaper', 'motionscaper', 'lightscaper']);
	const success = { result: 'success' };
	const skipped = { result: 'skipped' };
	const result = { plan: { ...success, outputs: { repository: 'false', products: '["soundscaper","lightscaper"]' } },
		repository: skipped, shared: success, soundscaper: success, framescaper: skipped, motionscaper: skipped, lightscaper: success };
	requireQualityWorkflowResults(result);
	assert.throws(() => requireQualityWorkflowResults({ ...result, lightscaper: { result: 'failure' } }), /lightscaper/u);
	assert.throws(() => requireQualityWorkflowResults({ ...result, soundscaper: skipped }), /soundscaper/u);
	assert.throws(() => requireQualityWorkflowResults({ ...result, plan: skipped }), /planning/u);
});

test('the duplicate next push records the qualifying PR and starts no shared or repository gate', () => {
	const plan = jobs.plan!.steps.find(step => step.id === 'plan')!;
	assert.equal(plan.env!.SCAPE_CAN_DEFER_TO_PR,
		"${{ github.event_name == 'push' && github.ref == 'refs/heads/next' && !github.event.forced }}");
	assert.equal(jobs.plan!.outputs!.equivalent_pr, '${{ steps.plan.outputs.equivalent_pr }}');
	assert.match(jobs.repository!.if!, /needs\.plan\.outputs\.equivalent_pr == ''/u);
	assert.match(jobs.shared!.if!, /needs\.plan\.outputs\.equivalent_pr == ''/u);
	assert.match(jobs.coverage!.if!, /needs\.plan\.outputs\.equivalent_pr == ''/u);
});
