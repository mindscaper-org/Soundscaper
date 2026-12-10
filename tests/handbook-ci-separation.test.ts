/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import test from 'node:test';
import { listNodeTestFiles } from '../scripts/lib/node-test-shards.mjs';
import { expandNpmScript, extractJob, readWorkflow } from './helpers/workflow-jobs.js';

test('handbook publication runs weekly or manually without any product gate', async () => {
	const workflow = await readWorkflow('handbook.yml');
	const header = workflow.slice(0, workflow.indexOf('\njobs:\n'));
	assert.match(header, /schedule:\s+(?:#.*\n\s+)*- cron: '43 4 \* \* 1'/u);
	assert.match(header, /workflow_dispatch:/u);
	assert.doesNotMatch(header, /push:|pull_request:|workflow_run:/u);
	assert.match(workflow, /product: \[soundscaper, framescaper\]/u);
	assert.match(workflow, /SCAPE_PRODUCT: \$\{\{ matrix\.product \}\}/u);
	assert.match(workflow, /npm run lint:docs/u);
	assert.match(workflow, /npm run typecheck:docs/u);
	assert.match(workflow, /npm run test:docs/u);
	assert.match(workflow, /npm run docs:check/u);
	assert.match(workflow, /npx playwright test --config config\/playwright\/playwright\.docs\.config\.mjs/u);
	assert.match(workflow, /node scripts\/prepare-handbook-deploy\.mjs/u);
	assert.match(workflow, /npx wrangler deploy --config wrangler\.handbook\.jsonc --env \$\{\{ matrix\.product \}\}/u);
	assert.doesNotMatch(workflow, /needs:|npm run (?:check(?::static)?|build(?::pages)?|test:browser)\s*\n/u);
	assert.match(workflow, /github\.ref == 'refs\/heads\/main'/u);
	const publishJob: string = extractJob(workflow, 'publish');
	const checkout = publishJob.split(/\n {6}- /u).find(step => step.includes('uses: actions/checkout@'));
	assert.ok(checkout);
	assert.match(checkout, /fetch-depth: 0/u, 'handbook pages use their full change history');
	assert.match(checkout, /persist-credentials: false/u);
});

test('product CI leaves handbook validation and publication to the Handbook workflow', async () => {
	for (const name of ['quality.yml', 'quality-suites.yml', 'quality-deploy.yml', 'desktop-preview.yml', 'soundscaper-stable-1.yml']) {
		const workflow = await readWorkflow(name);
		assert.doesNotMatch(workflow, /npm run (?:docs:|lint:docs|typecheck:docs|test:docs)|playwright\.docs\.config|ci-handbook-build|stage-handbook-build/u, name);
	}
	const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };
	for (const command of ['check:static', 'build:pages']) {
		assert.ok(expandNpmScript(scripts, command).every((script: string) => !/^(?:docs:|lint:docs|typecheck:docs|test:docs)/u.test(script)), command);
	}
	assert.doesNotMatch(scripts['build:pages'], /stage-handbook-build/u);
	assert.doesNotMatch(await readFile(new URL('../scripts/preflight-pages-deploy.mjs', import.meta.url), 'utf8'), /handbook|\/docs\//iu);
});

test('the product Node inventory retains editor integration and CI separation tests only', () => {
	const tests = listNodeTestFiles(resolve(import.meta.dirname, '..')).map(file => basename(file));
	assert.deepEqual(tests.filter(file => /^(?:handbook-|docs-)/u.test(file)), [
		'handbook-ci-separation.test.ts',
		'handbook-macro-controller-custody.test.ts',
	]);
});

test('handbook-only changes do not start product quality or desktop artifact builds', async () => {
	for (const name of ['quality.yml', 'desktop-nightly-tests.yml']) {
		const workflow = await readWorkflow(name);
		const header = workflow.slice(0, workflow.indexOf('\njobs:\n'));
		assert.equal(header.match(/paths-ignore:\n\s+- 'handbook\/\*\*'\n\s+- 'docs\/\*\*'\n\s+- 'tests\/browser\/handbook\/\*\*'/gu)?.length,
			name === 'quality.yml' ? 2 : undefined, name);
		if (name === 'desktop-nightly-tests.yml') assert.doesNotMatch(header, /^ {2}push:/mu);
	}
});
