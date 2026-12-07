/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

const revision = 'a'.repeat(40);
const head = 'b'.repeat(40);
const repository = 'owner/repo';
const artifact = (id: number, name: string, run: number, headRepository = 22) => ({
	id, name, expired: false, workflow_run: { id: run, repository_id: 21, head_repository_id: headRepository, head_sha: head },
});
const workflow = (id: number, name: string, conclusion = 'success') => ({
	id, path: `.github/workflows/${name}.yml`, event: 'pull_request', status: 'completed', conclusion,
	html_url: `https://github.com/${repository}/actions/runs/${id}`,
});

test('the handoff binds plans to the exact PR merge revision, head repository and coordinator', { skip: process.platform === 'win32' }, context => {
	const name = `quality-input-plans-${revision}`;
	const { result, outputs } = runHandoff('find-plan', context, {
		[name]: { artifacts: [artifact(3, name, 13, 23), artifact(2, name, 12), artifact(1, name, 11)] },
		'12': workflow(12, 'other'),
		'11': workflow(11, 'quality'),
	});
	assert.equal(result.status, 0, result.stderr);
	assert.equal(outputs, 'artifact=1\nrun=11\n');
});

test('a cancelled product fails the combined gate while retaining its successful sibling result', { skip: process.platform === 'win32' }, context => {
	const framescaper = 'quality-scope-1-framescaper';
	const soundscaper = 'quality-scope-1-soundscaper';
	const { result, outputs } = runHandoff('wait-products', context, {
		[framescaper]: { artifacts: [artifact(3, framescaper, 13)] },
		[soundscaper]: { artifacts: [artifact(2, soundscaper, 12)] },
		'13': workflow(13, 'quality-framescaper', 'cancelled'),
		'12': workflow(12, 'quality-soundscaper'),
	}, { SCAPE_QUALITY_PLAN_ARTIFACT: '1', SCAPE_QUALITY_PRODUCTS: '["framescaper","soundscaper"]' });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /failed or was cancelled for framescaper/u);
	assert.equal(outputs, 'passed=["soundscaper"]\nsoundscaper=12\n');
});

test('a direct next push hands its exact plan to a separately dispatched product workflow', { skip: process.platform === 'win32' }, context => {
	const name = `quality-input-plans-${head}`;
	const match = runHandoff('find-plan', context, {
		[name]: { artifacts: [artifact(1, name, 11, 21)] },
		'11': { ...workflow(11, 'quality'), event: 'push', head_branch: 'next' },
	}, { GITHUB_SHA: head, GITHUB_REF_NAME: 'next', GITHUB_EVENT_NAME: 'workflow_dispatch', SCAPE_QUALITY_HEAD_REPOSITORY: '21',
		SCAPE_QUALITY_PLAN_RUN: '11', SCAPE_QUALITY_DISPATCH_REVISION: head });
	assert.equal(match.result.status, 0, match.result.stderr);
	assert.equal(match.outputs, 'artifact=1\nrun=11\n');

	const receipt = 'quality-scope-1-soundscaper';
	const qualification = runHandoff('wait-products', context, {
		[receipt]: { artifacts: [artifact(2, receipt, 12, 21)] },
		'12': { ...workflow(12, 'quality-soundscaper'), event: 'workflow_dispatch' },
	}, { GITHUB_SHA: head, GITHUB_REF_NAME: 'next', GITHUB_EVENT_NAME: 'push', SCAPE_QUALITY_HEAD_REPOSITORY: '21',
		SCAPE_QUALITY_PLAN_ARTIFACT: '1', SCAPE_QUALITY_PRODUCTS: '["soundscaper"]' });
	assert.equal(qualification.result.status, 0, qualification.result.stderr);
	assert.equal(qualification.outputs, 'passed=["soundscaper"]\nsoundscaper=12\n');
});

function runHandoff(command: string, context: TestContext,
	responses: Readonly<Record<string, unknown>>, environment: NodeJS.ProcessEnv = {}) {
	const root = mkdtempSync(join(tmpdir(), 'scape-quality-handoff-'));
	context.after(() => rmSync(root, { force: true, recursive: true }));
	const output = join(root, 'output');
	writeFileSync(output, '');
	writeFileSync(join(root, 'gh'), `#!/usr/bin/env node
const responses = JSON.parse(process.env.QUALITY_API_RESPONSES);
const endpoint = process.argv[5];
const key = endpoint.endsWith('/artifacts') ? process.argv.find(arg => arg.startsWith('name=')).slice(5) : endpoint.split('/').at(-1);
console.log(JSON.stringify(responses[key] ?? { artifacts: [] }));
`, { mode: 0o700 });
	const entry = fileURLToPath(new URL('../scripts/quality-workflow-handoff.ts', import.meta.url));
	const result = spawnSync(process.execPath, [entry, command], { encoding: 'utf8', timeout: 5000,
		env: { ...process.env, PATH: `${root}${delimiter}${process.env.PATH ?? ''}`, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: repository,
			GITHUB_REPOSITORY_ID: '21', GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: revision, SCAPE_QUALITY_HEAD: head,
			SCAPE_QUALITY_HEAD_REPOSITORY: '22', SCAPE_QUALITY_PLAN_RUN: '', QUALITY_API_RESPONSES: JSON.stringify(responses), ...environment },
	});
	return { result, outputs: readFileSync(output, 'utf8') };
}
