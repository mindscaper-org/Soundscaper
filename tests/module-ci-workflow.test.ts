/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

interface Job {
	readonly needs?: string | string[];
	readonly uses?: string;
	readonly with?: Record<string, boolean | string>;
	readonly steps?: { readonly run?: string }[];
}
const require = createRequire(import.meta.url);
const { load } = require('js-yaml') as { load(input: string): { jobs: Record<string, Job> } };
const directory = new URL('../.github/workflows/', import.meta.url);
const workflow = (filename: string) => load(readFileSync(new URL(filename, directory), 'utf8'));

test('Soundscaper plans, qualifies, and deploys within one workflow', () => {
	const { plan, qualify, publish } = workflow('quality.yml').jobs;
	assert.ok(plan?.steps?.some(step => step.run === 'node scripts/plan-repository-quality.ts soundscaper'));
	assert.match(qualify?.uses ?? '', /^mindscaper-org\/common\/\.github\/workflows\/quality-suites\.yml@[a-f0-9]{40}$/u);
	assert.equal(qualify?.needs, 'plan');
	assert.deepEqual(qualify?.with, {
		scope: 'soundscaper',
		plan_artifact: '${{ needs.plan.outputs.artifact }}',
		plan_run: '${{ github.run_id }}',
		repository_scope: true,
	});
	assert.equal(publish?.needs, 'qualify');
	assert.equal(publish?.uses, './.github/workflows/quality-deploy.yml');
});

test("Soundscaper's stable release uses the same qualification before it can assemble packages", () => {
	const { quality, assemble } = workflow('soundscaper-stable-1.yml').jobs;
	assert.equal(quality?.uses, './.github/workflows/quality.yml');
	assert.ok(assemble?.needs?.includes('quality'));
});

test('Soundscaper workflows have local references and prerequisites', () => {
	const files = execFileSync('git', ['--no-replace-objects', 'ls-tree', '--name-only', 'HEAD:.github/workflows'], {
		encoding: 'utf8', cwd: new URL('../', import.meta.url),
	}).trim().split('\n');
	assert.deepEqual(files.filter(name => /^(?:framescaper|lightscaper|motionscaper|quality-\w+scaper)-/u.test(name)), []);
	for (const filename of files) {
		const { jobs } = workflow(filename);
		for (const [id, job] of Object.entries(jobs)) {
			if (job.uses?.startsWith('./.github/workflows/')) {
				assert.ok(files.includes(job.uses.replace('./.github/workflows/', '')), `${filename} / ${id}`);
			}
			for (const dependency of Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : []) {
				assert.ok(jobs[dependency], `${filename} / ${id} needs ${dependency}`);
			}
		}
	}
});
