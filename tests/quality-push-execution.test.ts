/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { readModuleExecutionPlan, type RepositoryModulePlan } from '../scripts/lib/check-module-repository.ts';
import { qualityExecution } from '../scripts/lib/quality-execution.ts';
import { planQualityWorkflow } from '../scripts/plan-quality-workflow.ts';
import { repositoryProductPlan } from '../scripts/plan-repository-quality.ts';

test('a direct push publishes its matrix and must meet the real product coverage floor before it can pass', context => {
	const source = resolve(import.meta.dirname, '..');
	const root = mkdtempSync(join(tmpdir(), 'quality-product-push-'));
	context.after(() => rmSync(root, { force: true, recursive: true }));
	const write = (file: string, value: string): void => {
		mkdirSync(dirname(join(root, file)), { recursive: true });
		writeFileSync(join(root, file), value);
	};
	const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
	const commit = (message: string): void => {
		git('add', '.');
		git('-c', 'user.name=Quality', '-c', 'user.email=quality@example.invalid', 'commit', '-qm', message);
	};
	git('init', '-q');
	write('.gitignore', '.wrangler/\ncoverage/\nnode_modules/\n');
	write('package.json', '{"type":"module"}');
	write('.c8rc.json', JSON.stringify({ all: true, extension: ['.js'], include: ['src/**/*.js'], exclude: [] }));
	const products = ['lightscaper', 'motionscaper', 'soundscaper', 'framescaper'];
	write('config/module-policy.json', JSON.stringify({ schemaVersion: 1, modules: products.map(id => ({
		id, sourcePrefixes: [`src/${id}/`], nodeTests: [`tests/${id}.test.js`], products: [id],
	})), browserTests: [{ files: ['tests/browser/audio-editor-*.spec.js'], modules: ['soundscaper'],
		products: ['soundscaper', 'framescaper'] }] }));
	write('tests/browser/audio-editor-audio.spec.js', "export const route = '/embed/en/';");
	write('tests/browser/audio-editor-peer.spec.js', "export const route = '/framescaper/embed/en/';");
	copyFileSync(join(source, 'config/coverage-gates.json'), join(root, 'config/coverage-gates.json'));
	mkdirSync(join(root, 'scripts'));
	copyFileSync(join(source, 'scripts/check-shard-coverage.mjs'), join(root, 'scripts/check-shard-coverage.mjs'));
	symlinkSync(join(source, 'scripts/lib'), join(root, 'scripts/lib'), 'dir');
	symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'), 'dir');
	for (const product of products) {
		write(`src/${product}/catalog.js`, 'export function catalog() { return 1; }');
		write(`tests/${product}.test.js`, `import { catalog } from '../src/${product}/catalog.js'; catalog();`);
	}
	commit('verified baseline');
	const base = git('rev-parse', 'HEAD');
	write('src/lightscaper/catalog.js', 'export function catalog() { return 2; }');
	commit('catalog edit');
	const planFile = join(root, '.wrangler/module-plan.json');
	const output = join(root, '.wrangler/job-outputs');
	const env = { ...process.env, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/next', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' };
	const plan = (event: string, ref: string, comparison: string): RepositoryModulePlan => {
		execFileSync(process.execPath, [join(source, 'scripts/check-modules.ts'), '--ci', '--list', `--root=${root}`,
			`--base=${comparison}`, `--output=${planFile}`], { env: { ...env, GITHUB_EVENT_NAME: event, GITHUB_REF: ref } });
		return JSON.parse(readFileSync(planFile, 'utf8')) as RepositoryModulePlan;
	};
	for (const [event, ref, comparison] of [
		['push', 'refs/heads/main', 'full'], ['schedule', 'refs/heads/main', base],
		['workflow_dispatch', 'refs/heads/next', base], ['push', 'refs/tags/motionscaper-v1', base],
	]) assert.equal(plan(event!, ref!, comparison!).mode, 'full');
	for (const branch of ['main', 'next']) {
		assert.deepEqual(plan('push', `refs/heads/${branch}`, base).nodeTests, ['tests/lightscaper.test.js']);
	}
	const admit = (scope: string) => spawnSync(process.execPath, [join(source, 'scripts/quality-job-outputs.ts'), planFile], {
		cwd: root, env: { ...env, SCAPE_QUALITY_SCOPE: scope }, encoding: 'utf8',
	});
	assert.equal(admit('lightscaper').status, 0);
	assert.match(admit('motionscaper').stderr, /does not qualify motionscaper/u);
	assert.match(readFileSync(output, 'utf8'), /^node=\["common-1"\]$/mu);
	const raw = join(root, 'coverage/raw');
	execFileSync(process.execPath, ['tests/lightscaper.test.js'], { cwd: root, env: { ...process.env, NODE_V8_COVERAGE: raw } });
	const shards = join(root, 'coverage/shards');
	mkdirSync(shards);
	copyFileSync(join(raw, readdirSync(raw)[0]!), join(shards, 'common-1.json'));
	// The catalog target also requires the dedicated browser GPU proof.
	write('coverage/shards/browser-chromium-lightscaper-gpu.json', '{"result":[]}');
	const score = () => spawnSync(process.execPath, ['scripts/check-shard-coverage.mjs'], { cwd: root,
		env: { ...process.env, SCAPE_MODULE_PLAN: planFile }, encoding: 'utf8' });
	const good = score();
	assert.equal(good.status, 0, good.stderr || good.stdout);
	assert.match(good.stdout, /lightscaper\/lightscaper: lines 100\.00%/u);
	write('src/lightscaper/unused.js', 'export function unused() { return 2; }');
	plan('push', 'refs/heads/next', base);
	const bad = score();
	assert.equal(bad.status, 1, bad.stdout);
	assert.match(bad.stderr, /below 98%/u);

	commit('lightscaper changes awaiting qualification');
	const light = git('rev-parse', 'HEAD');
	write('src/motionscaper/catalog.js', 'export function catalog() { return 3; }');
	commit('later motionscaper change');
	assert.deepEqual([...planQualityWorkflow(root, base, {}).keys()], ['lightscaper', 'motionscaper']);
	const soundscaper = repositoryProductPlan(root, 'soundscaper');
	assert.deepEqual(soundscaper.nodeTests, ['tests/soundscaper.test.js']);
	assert.deepEqual(soundscaper.browserTests, ['tests/browser/audio-editor-audio.spec.js']);
	assert.deepEqual(qualityExecution(soundscaper).sites, ['soundscaper']);
	assert.equal(soundscaper.productGate, true);
	assert.equal(qualityExecution(soundscaper).dualOrigin, false);
	assert.equal(qualityExecution(repositoryProductPlan(root, 'lightscaper')).gpu, true);
	const scoped = planQualityWorkflow(root, base, { lightscaper: light });
	assert.deepEqual([...scoped.keys()], ['motionscaper']);
	assert.deepEqual(scoped.get('motionscaper')?.nodeTests, ['tests/motionscaper.test.js']);
	assert.equal(planQualityWorkflow(root, null, {}).get('shared')?.qualityPartition, 'shared');
	assert.deepEqual([...planQualityWorkflow(root, null, {}, light).keys()], ['motionscaper']);
	assert.deepEqual([...planQualityWorkflow(root, null, { lightscaper: base }, light).keys()], ['lightscaper', 'motionscaper']);
	write('src/shared.ts', 'export const shared = true;');
	assert.equal(planQualityWorkflow(root, null, {}, light).get('shared')?.qualityPartition, 'shared');

	const entry = new URL('../scripts/plan-quality-workflow.ts', import.meta.url).href;
	const selectionPath = join(root, '.wrangler/quality-plans');
	const writeWorkflowPlan = (fullProductCI: boolean, comparison?: string): string => {
		rmSync(selectionPath, { force: true, recursive: true });
		writeFileSync(output, '');
		execFileSync(process.execPath, ['--input-type=module', '-e',
			`import { writeQualityWorkflowPlan } from ${JSON.stringify(entry)}; writeQualityWorkflowPlan(process.cwd());`], {
			cwd: root,
			env: { ...env, SCAPE_QUALITY_FULL_PRODUCT_CI: String(fullProductCI), SCAPE_PULL_REQUEST_BASE: comparison ?? '',
				SCAPE_QUALITY_BASES: '{}', SCAPE_QUALITY_BOOTSTRAP_BASE: '', SCAPE_CAN_DEFER_TO_PR: 'false' },
		});
		return readFileSync(output, 'utf8');
	};
	assert.match(writeWorkflowPlan(false), /^combined=false\nproducts=\["soundscaper"\]/u);
	const sharedExecution = () => qualityExecution(readModuleExecutionPlan(root, join(selectionPath, 'shared.json')));
	const partial = sharedExecution();
	assert.deepEqual([partial.gpu, partial.links, partial.dualOrigin, partial.native], [false, false, true, true]);
	assert.equal(existsSync(join(selectionPath, 'coverage.json')), false);
	for (const product of ['lightscaper', 'framescaper', 'motionscaper']) {
		assert.equal(existsSync(join(selectionPath, `${product}.json`)), false);
	}
	assert.match(writeWorkflowPlan(true), /^combined=true\nproducts=\["soundscaper","framescaper","lightscaper","motionscaper"\]/u);
	const full = sharedExecution();
	assert.deepEqual([full.gpu, full.links, full.dualOrigin, full.native], [true, true, true, true]);
	assert.equal(existsSync(join(selectionPath, 'coverage.json')), true);
	rmSync(join(root, 'src/shared.ts'));
	assert.match(writeWorkflowPlan(false, base), /^combined=false\nproducts=\[\]/u);
	assert.equal(existsSync(join(selectionPath, 'shared.json')), false);
	write('src/soundscaper/catalog.js', 'export function catalog() { return 4; }');
	assert.match(writeWorkflowPlan(false, base), /^combined=false\nproducts=\["soundscaper"\]/u);
	assert.equal(existsSync(join(selectionPath, 'shared.json')), false);
});
