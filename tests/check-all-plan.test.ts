/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { createCheckAllPlan } from '../scripts/lib/check-all-plan.ts';
import { runCheckTasks } from '../scripts/lib/check-all-scheduler.ts';

const root = new URL('../', import.meta.url).pathname.replace(/\/$/u, '');
const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> };

test('check-all includes every static gate, all Node shards, fresh coverage and all browser projects', () => {
	const plan = createCheckAllPlan(root, '/npm-cli.js', scripts);
	for (const script of ['check:architecture', 'audit:ci', 'typecheck:sources', 'typecheck:tests']) {
		assert.ok(plan.some(job => job.args.includes(script)), script);
	}
	assert.ok(plan.every(job => !job.args.includes('docs:check')), 'handbook builds have their own weekly workflow');
	assert.equal(plan.filter(job => job.id.startsWith('lint/')).length, 8);
	const node = plan.filter(job => job.id.startsWith('node/'));
	assert.deepEqual(node.map(job => job.id), [
		'node/common-1', 'node/common-2', 'node/framescaper', 'node/soundscaper', 'node/lightscaper', 'node/motionscaper',
	]);
	assert.equal(new Set(node.map(job => job.args.find(arg => arg.startsWith('--coverage-directory=')))).size, 6);
	const coverage = plan.find(job => job.id === 'coverage');
	assert.equal(coverage?.dependsOn.length, node.length);
	for (const dependency of coverage?.dependsOn ?? []) {
		const compact = plan.find(job => job.id === dependency);
		assert.equal(compact?.dependsOn.length, 1);
		assert.ok(compact?.dependsOn[0].startsWith('node/'));
	}
	const browser = plan.filter(job => job.browser);
	assert.equal(browser.length, 4);
	assert.deepEqual(browser.map(job => job.args.find(arg => arg.startsWith('--suite-shard='))), ['--suite-shard=1/4', '--suite-shard=2/4', '--suite-shard=3/4', '--suite-shard=4/4']);
	assert.ok(browser.every(job => !job.args.some(arg => arg.startsWith('--project='))), 'the ordinary suite runs all three engines');
	assert.equal(new Set(browser.map(job => job.args.find(arg => arg.startsWith('--output=')))).size, 4);
	assert.ok(browser.every(job => job.dependsOn.includes('build')));
	assert.ok(plan.find(job => job.id === 'build')?.args.includes('pretest:browser'));
});

test('check-all refuses to silently omit a newly added unsupported static command', () => {
	assert.throws(() => createCheckAllPlan(root, '/npm-cli.js', { ...scripts, 'check:static': `${scripts['check:static']} && echo omitted` }), /check:static/u);
});

test('check-all browser shards retain native qualification with one worker and no retries', () => {
	const browser = createCheckAllPlan(root, '/npm-cli.js', scripts).filter(job => job.browser);
	assert.equal(browser.length, 4);
	for (const job of browser) {
		assert.deepEqual(job.args.filter(arg => arg.startsWith('--workers=')), ['--workers=1'], job.id);
		assert.deepEqual(job.args.filter(arg => arg.startsWith('--retries=')), ['--retries=0'], job.id);
	}
});

test('check-all provisions independent readers before any Node or browser test shard starts', () => {
	const plan = createCheckAllPlan(root, '/npm-cli.js', scripts);
	const preparation = plan.find(task => task.id === 'prepare/interchange');
	assert.ok(preparation, 'the full selection needs its independent OTIO and DAWproject readers');
	assert.deepEqual(preparation.args, ['/npm-cli.js', 'run', 'provision:interchange-conformance']);
	for (const task of plan.filter(task => task.id.startsWith('node/') || task.browser)) {
		assert.ok(task.dependsOn.includes(preparation.id), `${task.id} must wait for verified reference readers`);
	}
});

test('check-all installs Electron once before any Node shard can launch it', async () => {
	const plan = createCheckAllPlan(root, '/npm-cli.js', scripts);
	const [preparation] = plan.filter(task => task.id === 'prepare/electron');
	assert.ok(preparation);
	assert.deepEqual(preparation.args, [
		'--import', `${root}/scripts/ci-github-release-fetch.mjs`, `${root}/node_modules/electron/install.js`,
	]);
	const states = await runCheckTasks(plan, task => Promise.resolve(task.id === preparation.id ? 1 : 0));
	for (const task of plan.filter(task => task.id.startsWith('node/'))) {
		assert.ok(task.dependsOn.includes(preparation.id), `${task.id} must wait for Electron`);
		assert.equal(states.get(task.id), 'blocked');
	}
	assert.equal(states.get('browser/1'), 'passed');
});

test('reader preparation failure blocks dependent suites without executing their test commands', async () => {
	const plan = createCheckAllPlan(root, '/npm-cli.js', scripts);
	const started: string[] = [];
	const states = await runCheckTasks(plan, task => {
		started.push(task.id);
		return Promise.resolve(task.id === 'prepare/interchange' ? 1 : 0);
	});
	assert.equal(states.get('prepare/interchange'), 'failed');
	for (const task of plan.filter(task => task.id.startsWith('node/') || task.browser)) {
		assert.equal(states.get(task.id), 'blocked');
		assert.equal(started.includes(task.id), false);
	}
	assert.equal(states.get('coverage'), 'blocked');
	assert.equal(states.get('check:architecture'), 'passed', 'independent static diagnostics can still finish');
});
