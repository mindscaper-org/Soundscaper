/* SPDX-License-Identifier: AGPL-3.0-only */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PRODUCT_IDS } from '../src/common/product-identities.js';
import { prepareRepositoryModulePlans, type RepositoryModulePlan } from './lib/check-module-repository.ts';
import { qualityExecution } from './lib/quality-execution.ts';
import { findEquivalentNextPullRequest } from './quality-equivalent-pull-request.ts';

const MAX_ACTIVE_RUNNERS = 19;
const axes = ['node', 'browser', 'firefox'] as const;

export function boundProductQualityRunners(plans: ReadonlyMap<string, RepositoryModulePlan>): Map<string, RepositoryModulePlan> {
	const limited = new Map(plans);
	const count = (run: ReturnType<typeof qualityExecution>): number => run.node.length + 2 * run.browser.length + run.firefox.length + Number(run.gpu);
	const active = (): number => [...limited.values()].reduce((total, plan) => total + count(qualityExecution(plan)), 0);
	while (active() > MAX_ACTIVE_RUNNERS) {
		const ranked = [...limited].map(([id, plan]) => ({ id, plan, run: qualityExecution(plan) }))
			.sort((a, b) => count(b.run) - count(a.run) || a.id.localeCompare(b.id));
		const candidate = ranked.find(({ run }) => axes.some(axis => run[axis].length > 1));
		const axis = candidate && [...axes].sort((a, b) => candidate.run[b].length - candidate.run[a].length)
			.find(key => candidate.run[key].length > 1);
		if (!candidate || !axis) throw new Error('The product checks exceed the Quality runner limit.');
		const { id, plan, run } = candidate;
		const limits = { node: Math.max(1, run.node.length), browser: Math.max(1, run.browser.length), firefox: Math.max(1, run.firefox.length) };
		limits[axis]--;
		limited.set(id, { ...plan, qualityShardLimits: limits });
	}
	return limited;
}

export function planQualityWorkflow(root: string, repositoryBase: string | null, productBases: Readonly<Record<string, string | null>>,
	bootstrapBase?: string): ReadonlyMap<string, RepositoryModulePlan> {
	return planPreparedQuality(prepareRepositoryModulePlans(root), repositoryBase, productBases, bootstrapBase);
}

function planPreparedQuality(collect: ReturnType<typeof prepareRepositoryModulePlans>, repositoryBase: string | null,
	productBases: Readonly<Record<string, string | null>>, bootstrapBase?: string):
	ReadonlyMap<string, RepositoryModulePlan> {
	const full = () => new Map([['repository', collect({ full: true, productChecks: true })]]);
	const comparisonBase = repositoryBase ?? bootstrapBase;
	if (!comparisonBase) return full();
	const comparisons = new Map<string, { repository: RepositoryModulePlan; products: ReadonlyMap<string, RepositoryModulePlan> }>();
	const compare = (base: string) => {
		const existing = comparisons.get(base);
		if (existing) return existing;
		let products: ReadonlyMap<string, RepositoryModulePlan> = new Map();
		const repository = collect({ base, productChecks: true, receiveProductPlans: plans => { products = plans; } });
		const result = { repository, products };
		comparisons.set(base, result);
		return result;
	};
	const baseline = compare(comparisonBase);
	if (!baseline.products.size) return repositoryBase ? new Map([['repository', baseline.repository]]) : full();
	const selected = new Map<string, RepositoryModulePlan>();
	for (const id of PRODUCT_IDS) {
		const candidate = compare(productBases[id] ?? comparisonBase);
		if (candidate.repository.mode === 'full' || (candidate.repository.modules.length > 0 && !candidate.products.size)) {
			// With shared inputs still unverified, the current push can qualify
			// one complete product suite but cannot advance repository coverage.
			if (repositoryBase) return full();
			const scope = baseline.products.get(id);
			if (scope) selected.set(id, scope);
			continue;
		}
		const scope = candidate.products.get(id);
		if (scope) selected.set(id, scope);
	}
	return boundProductQualityRunners(selected);
}

export function writeQualityWorkflowPlan(root: string): void {
	const bases = JSON.parse(process.env.SCAPE_QUALITY_BASES || '{}') as Record<string, string | null>;
	const repositoryBase = process.env.SCAPE_PULL_REQUEST_BASE || bases.repository || null;
	const collect = prepareRepositoryModulePlans(root);
	const plans = planPreparedQuality(collect, repositoryBase, bases, process.env.SCAPE_QUALITY_BOOTSTRAP_BASE || undefined);
	const repositoryPlan = plans.get('repository');
	const { SCAPE_CAN_DEFER_TO_PR, GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
	if (SCAPE_CAN_DEFER_TO_PR === 'true' && GITHUB_REPOSITORY && repositoryPlan?.mode === 'full') {
		const run = findEquivalentNextPullRequest(root, GITHUB_REPOSITORY, Number(GITHUB_REPOSITORY_ID), repositoryPlan.revision,
			base => collect({ base, productChecks: true }).mode === 'full');
		if (run !== undefined) {
			if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `equivalent_pr=${run}\nrepository=false\nproducts=[]\nbootstrap=false\n`);
			const url = `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${GITHUB_REPOSITORY}/actions/runs/${run}`;
			const summary = `Repository Quality for this tree is covered by the [pull request run](${url}).\n`;
			if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
			process.stdout.write(summary);
			return;
		}
	}
	const directory = resolve(root, '.wrangler/quality-plans');
	mkdirSync(directory, { recursive: true });
	for (const [scope, plan] of plans) writeFileSync(resolve(directory, `${scope}.json`), JSON.stringify(plan) + '\n');
	const products = [...plans.keys()].filter(id => id !== 'repository');
	const bootstrap = repositoryBase === null && !plans.has('repository');
	if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT,
		`repository=${String(plans.has('repository'))}\nproducts=${JSON.stringify(products)}\nbootstrap=${String(bootstrap)}\n`);
	if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY,
		[...plans].map(([scope, plan]) => `- **${scope}** at \`${plan.revision}\` against \`${plan.comparisonRevision ?? 'full run'}\`: `
			+ `${plan.nodeTests.length} Node files, ${plan.browserTests.length} browser specs.\n`
			+ (plan.reasons[0] ? `  ${plan.reasons[0]}\n` : '')).join('') || 'No outstanding product changes.\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	writeQualityWorkflowPlan(resolve(import.meta.dirname, '..'));
}
