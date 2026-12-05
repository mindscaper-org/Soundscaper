/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

interface Step { id?: string; name: string; if?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> }
interface Job { needs?: string[] | string; if?: string; env?: Record<string, string>; steps: Step[] }
const require = createRequire(import.meta.url);
const { load } = require('js-yaml') as { load: (input: string) => {
	on: { push: { branches: string[] }; schedule: { cron: string }[] }; jobs: Record<string, Job>;
} };
const { on, jobs } = load(readFileSync(new URL('../.github/workflows/quality.yml', import.meta.url), 'utf8'));

test('direct pushes use verified branch history and force pushes take the full fallback', () => {
	assert.deepEqual(on.push.branches, ['main', 'next']);
	assert.ok(on.schedule.length);
	const desktop = load(readFileSync(new URL('../.github/workflows/desktop-preview.yml', import.meta.url), 'utf8'));
	assert.ok(on.schedule.every(entry => !desktop.on.schedule.some(other => other.cron === entry.cron)),
		'full Quality and desktop qualification share the same 20 runners');
	const baseline = jobs.build!.steps.find(step => step.id === 'baseline')!;
	assert.match(baseline.if!, /github\.event_name == 'push'.*github\.ref_type == 'branch'.*!github\.event\.forced/u);
	assert.equal(baseline.env!.SCAPE_PUSH_BEFORE, '${{ github.event.before }}');
	assert.equal(baseline.run, 'node scripts/quality-push-base.ts');
	const plan = jobs.build!.steps.find(step => step.id === 'execution')!;
	assert.equal(plan.env!.SCAPE_MODULE_BASE, "${{ github.event.pull_request.base.sha || steps.baseline.outputs.base || 'full' }}");
});

test('Quality produces one module plan and supplies the same revision artifact to every test consumer', () => {
	const producer = jobs.build!;
	const planning = producer.steps.findIndex(step => step.name === 'Plan affected module checks');
	assert.ok(planning >= 0 && planning < producer.steps.findIndex(step => step.name === 'Build the site'));
	assert.match(producer.steps[planning]!.run!, /--ci.*--base=.*--list.*--output=\.wrangler\/module-plan\.json/u);
	const artifact = producer.steps.find(step => step.name === 'Upload the revision-bound module plan')!.with!.name;
	for (const id of ['tests', 'browser', 'firefox', 'coverage']) {
		const job = jobs[id]!;
		assert.equal(job.env!.SCAPE_MODULE_PLAN, '.wrangler/module-plan.json');
		assert.equal(job.steps.find(step => step.name === 'Download the revision-bound module plan')!.with!.name, artifact);
	}
});

test('Quality aggregate observes every prerequisite even when a dependency failed', () => {
	const aggregate = jobs.coverage!;
	assert.equal(aggregate.if, 'always()');
	for (const id of ['build', 'tests', 'native-platform-compile', 'browser', 'firefox', 'browser-lightscaper-gpu', 'lint', 'typecheck', 'audits']) {
		assert.ok(Array.isArray(aggregate.needs) && aggregate.needs.includes(id));
	}
	const validation = aggregate.steps.findIndex(step => step.name === 'Require every planned prerequisite to succeed');
	assert.ok(validation >= 0 && validation < aggregate.steps.findIndex(step => step.name === "Download every shard's coverage"));
	assert.equal(aggregate.steps[validation]!.env!.SCAPE_QUALITY_RESULTS, '${{ toJSON(needs) }}');
});
