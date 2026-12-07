/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { equivalentPullRequestRun } from '../scripts/quality-equivalent-pull-request.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const repository = { id: 21 };
const pull = { head: { ref: 'next', sha: head, repo: repository }, base: { ref: 'main', sha: base, repo: repository } };
const run = { id: 101, event: 'pull_request', status: 'in_progress', conclusion: null, head_sha: head,
	head_repository: repository, pull_requests: [pull] };

test('a same-repository pull request can cover the full push for the exact tree', () => {
	assert.equal(equivalentPullRequestRun([run], repository.id, head, candidate => candidate === base), run.id);
	assert.equal(equivalentPullRequestRun([{ ...run, status: 'completed', conclusion: 'success' }], repository.id, head, () => true), run.id);
});

test('a partial or different merge plan, foreign fork, or abandoned run leaves the push gate active', () => {
	assert.equal(equivalentPullRequestRun([run], repository.id, head, () => false), undefined);
	for (const candidate of [
		{ ...run, event: 'push' },
		{ ...run, head_sha: 'c'.repeat(40) },
		{ ...run, status: 'completed', conclusion: 'cancelled' },
		{ ...run, status: 'completed', conclusion: 'failure' },
		{ ...run, pull_requests: [{ ...pull, head: { ...pull.head, repo: { id: 99 } } }] },
		{ ...run, pull_requests: [{ ...pull, base: { ...pull.base, ref: 'release' } }] },
	]) assert.equal(equivalentPullRequestRun([candidate], repository.id, head, () => true), undefined);
});

test('only an equivalent Quality plan publishes an empty selection and defers the push coverage', { skip: process.platform === 'win32' }, context => {
	const root = mkdtempSync(join(tmpdir(), 'quality-equivalent-pr-'));
	context.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
	const commit = (message: string): string => {
		git('add', '--', 'config', 'src', 'tests', 'package.json');
		git('-c', 'user.name=Quality', '-c', 'user.email=quality@example.invalid', 'commit', '-qm', message);
		return git('rev-parse', 'HEAD');
	};
	git('init', '-q');
	mkdirSync(join(root, 'config'));
	mkdirSync(join(root, 'src/soundscaper'), { recursive: true });
	mkdirSync(join(root, 'tests'));
	writeFileSync(join(root, '.gitignore'), '.wrangler/\n');
	git('add', '--', '.gitignore');
	writeFileSync(join(root, 'config/module-policy.json'), JSON.stringify({ schemaVersion: 1, globalInputs: ['package.json'],
		modules: [{ id: 'soundscaper', sourcePrefixes: ['src/soundscaper/'], nodeTests: ['tests/soundscaper.test.js'], products: ['soundscaper'] }] }));
	writeFileSync(join(root, 'src/soundscaper/fixture.ts'), 'export const fixture = 1;');
	writeFileSync(join(root, 'tests/soundscaper.test.js'), "import '../src/soundscaper/fixture.ts';");
	const metadata = join(root, 'package.json');
	writeFileSync(metadata, '{"type":"module"}');
	const commitBase = commit('base');
	writeFileSync(metadata, '{"type":"module","private":true}');
	const commitHead = commit('global input');
	const staging = join(root, '.wrangler');
	mkdirSync(staging);
	writeFileSync(join(staging, 'gh'), '#!/usr/bin/env node\nconsole.log(process.env.QUALITY_PR_FIXTURE);\n', { mode: 0o700 });
	const output = join(staging, 'outputs');
	const entry = new URL('../scripts/plan-quality-workflow.ts', import.meta.url).href;
	const invoke = (prBase: string, current = commitHead, verifiedBase?: string): string => {
		writeFileSync(output, '');
		execFileSync(process.execPath, ['--input-type=module', '-e',
			`import { writeQualityWorkflowPlan } from ${JSON.stringify(entry)}; writeQualityWorkflowPlan(process.cwd());`], {
			cwd: root, env: { ...process.env, PATH: `${staging}${delimiter}${process.env.PATH ?? ''}`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '',
				GITHUB_REPOSITORY: 'owner/repo', GITHUB_REPOSITORY_ID: String(repository.id), SCAPE_CAN_DEFER_TO_PR: 'true',
				SCAPE_PULL_REQUEST_BASE: '', SCAPE_QUALITY_BASES: JSON.stringify({ repository: verifiedBase }), SCAPE_QUALITY_BOOTSTRAP_BASE: '',
				QUALITY_PR_FIXTURE: JSON.stringify([{ ...run, head_sha: current,
					pull_requests: [{ head: { ...pull.head, sha: current }, base: { ...pull.base, sha: prBase } }] }]) },
		});
		return readFileSync(output, 'utf8');
	};
	assert.match(invoke(commitBase), /^combined=false\nproducts=\[\]\nbootstrap=false\nequivalent_pr=101/mu);
	assert.equal(existsSync(join(staging, 'quality-plans/coverage.json')), false);
	assert.deepEqual(JSON.parse(readFileSync(join(staging, 'quality-plans/selection.json'), 'utf8')), {
		schemaVersion: 1, revision: commitHead, products: [], combined: false, equivalentPr: 101,
	});
	assert.match(invoke(commitHead), /^combined=true/u, 'a PR with no changes cannot substitute for a full push');
	assert.equal(existsSync(join(staging, 'quality-plans/repository.json')), false);
	assert.equal(existsSync(join(staging, 'quality-plans/coverage.json')), true);
	writeFileSync(join(root, 'src/soundscaper/fixture.ts'), 'export const fixture = 2;');
	const scoped = commit('Soundscaper only');
	assert.match(invoke(commitHead, scoped, commitHead), /^combined=false\nproducts=\[\]\nbootstrap=false\nequivalent_pr=101/mu);
	assert.match(invoke(scoped, scoped, commitHead), /^combined=false\nproducts=\["soundscaper"\]/u);
});
