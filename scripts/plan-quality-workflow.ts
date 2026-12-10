/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PRODUCT_IDS } from '../src/common/product-identities.js';
import { prepareRepositoryModulePlans, type RepositoryModulePlan } from './lib/check-module-repository.ts';
import { qualityExecution } from './lib/quality-execution.ts';
import { distributeQualityPlan } from './lib/quality-distributed-plan.ts';
import { findEquivalentNextPullRequest } from './quality-equivalent-pull-request.ts';

// Three repository-wide static jobs can run alongside focused product checks.
const MAX_ACTIVE_RUNNERS = 16;
const axes = ['node', 'browser', 'firefox'] as const;

export function boundProductQualityRunners(plans: ReadonlyMap<string, RepositoryModulePlan>): Map<string, RepositoryModulePlan> {
	const limited = plans.size < 4 ? new Map(plans) : new Map([...plans].map(([id, plan]) => [id, { ...plan,
		qualityShardLimits: { node: 5, browser: 3, firefox: 4, ...plan.qualityShardLimits, browserParallel: 1 } }]));
	const count = (run: ReturnType<typeof qualityExecution>): number => run.node.length + (run.browser.length ? run.browserParallel : 0) + run.firefox.length + Number(run.gpu);
	const active = (): number => [...limited.values()].reduce((total, plan) => total + count(qualityExecution(plan)), 0);
	while (active() > MAX_ACTIVE_RUNNERS) {
		const ranked = [...limited].map(([id, plan]) => ({ id, plan, run: qualityExecution(plan) }))
			.sort((a, b) => count(b.run) - count(a.run) || a.id.localeCompare(b.id));
		const candidate = ranked.find(({ run }) => axes.some(axis => run[axis].length > 1));
		const axis = candidate && [...axes].sort((a, b) => candidate.run[b].length - candidate.run[a].length)
			.find(key => candidate.run[key].length > 1);
		if (!candidate || !axis) throw new Error('The product checks exceed the Quality runner limit.');
		const { id, plan, run } = candidate;
		const limits = { node: Math.max(1, run.node.length), browser: Math.max(1, run.browser.length), firefox: Math.max(1, run.firefox.length),
			browserParallel: plan.qualityShardLimits?.browserParallel };
		limits[axis]--;
		limited.set(id, { ...plan, qualityShardLimits: limits });
	}
	return limited;
}

export function planQualityWorkflow(root: string, repositoryBase: string | null, productBases: Readonly<Record<string, string | null>>,
	bootstrapBase?: string): ReadonlyMap<string, RepositoryModulePlan> {
	const collect = prepareRepositoryModulePlans(root);
	return distributedPlans(collect, planPreparedQuality(collect, repositoryBase, productBases, bootstrapBase));
}

function distributedPlans(collect: ReturnType<typeof prepareRepositoryModulePlans>, plans: ReadonlyMap<string, RepositoryModulePlan>) {
	const combined = plans.get('coverage');
	if (!combined) return plans;
	let distributed: ReadonlyMap<string, RepositoryModulePlan> | undefined;
	collect({ full: true, receiveInventory: (policy, suites) => { distributed = distributeQualityPlan(combined, policy, suites); } });
	if (!distributed) throw new Error('Quality could not assign the shared test inventory.');
	return distributed;
}

function coversQualityPlan(required: ReadonlyMap<string, RepositoryModulePlan>, candidate: ReadonlyMap<string, RepositoryModulePlan>): boolean {
	return [...required].every(([scope, plan]) => {
		const covered = candidate.get(scope);
		if (covered?.mode !== plan.mode || covered.productGate !== plan.productGate) return false;
		return (['modules', 'products', 'nodeTests', 'browserTests'] as const).every(field => {
			const available = new Set(covered[field]);
			return plan[field].every(value => available.has(value));
		});
	});
}

function planPreparedQuality(collect: ReturnType<typeof prepareRepositoryModulePlans>, repositoryBase: string | null,
	productBases: Readonly<Record<string, string | null>>, bootstrapBase?: string):
	ReadonlyMap<string, RepositoryModulePlan> {
	const full = () => new Map([['coverage', collect({ full: true, productChecks: true })]]);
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
	if (!baseline.products.size) {
		if (!repositoryBase) return full();
		const plan = baseline.repository;
		return plan.mode === 'focused' && !plan.modules.length && !plan.nodeTests.length && !plan.browserTests.length
			? new Map() : new Map([['coverage', plan]]);
	}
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
	const selected = planPreparedQuality(collect, repositoryBase, bases, process.env.SCAPE_QUALITY_BOOTSTRAP_BASE || undefined);
	const combined = selected.get('coverage');
	const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
	const { SCAPE_CAN_DEFER_TO_PR, GITHUB_REPOSITORY, GITHUB_REPOSITORY_ID, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
	const equivalentPr = SCAPE_CAN_DEFER_TO_PR === 'true' && GITHUB_REPOSITORY && selected.size > 0
		? findEquivalentNextPullRequest(root, GITHUB_REPOSITORY, Number(GITHUB_REPOSITORY_ID), revision,
			base => coversQualityPlan(selected, planPreparedQuality(collect, base, {}))) : undefined;
	const fullProductCI = process.env.SCAPE_QUALITY_FULL_PRODUCT_CI !== 'false';
	const plans = new Map(equivalentPr ? [] : distributedPlans(collect, selected));
	if (!fullProductCI) {
		for (const product of PRODUCT_IDS) if (product !== 'soundscaper') plans.delete(product);
		const shared = plans.get('shared');
		if (shared) plans.set('shared', { ...shared, qualitySharedChecks: 'soundscaper' });
	}
	const directory = resolve(root, '.wrangler/quality-plans');
	mkdirSync(directory, { recursive: true });
	for (const [scope, plan] of plans) writeFileSync(resolve(directory, `${scope}.json`), JSON.stringify(plan) + '\n');
	const products = [...plans.keys()].filter(id => id !== 'shared');
	const bootstrap = !equivalentPr && repositoryBase === null && !combined;
	// A partial run cannot certify combined coverage or unlock a coordinated deploy.
	const selection = { schemaVersion: 1, revision, products, combined: !equivalentPr && fullProductCI && Boolean(combined), equivalentPr: equivalentPr ?? null };
	writeFileSync(resolve(directory, 'selection.json'), JSON.stringify(selection) + '\n');
	if (selection.combined) writeFileSync(resolve(directory, 'coverage.json'), JSON.stringify(combined) + '\n');
	if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT,
		`combined=${String(selection.combined)}\nproducts=${JSON.stringify(products)}\nbootstrap=${String(bootstrap)}\nequivalent_pr=${equivalentPr ?? ''}\nshared=${String(plans.has('shared'))}\n`);
	if (equivalentPr) {
		const url = `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${GITHUB_REPOSITORY}/actions/runs/${equivalentPr}`;
		const summary = `Quality for this tree is covered by the [pull request run](${url}).\n`;
		if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, summary);
		process.stdout.write(summary);
		return;
	}
	if (GITHUB_STEP_SUMMARY) {
		if (!fullProductCI) appendFileSync(GITHUB_STEP_SUMMARY, 'Automatic product qualification is paused for Framescaper, Lightscaper and Motionscaper.\n\n');
		appendFileSync(GITHUB_STEP_SUMMARY,
			[...plans].map(([scope, plan]) => `- **${scope}** at \`${plan.revision}\` against \`${plan.comparisonRevision ?? 'full run'}\`\n`
				+ `  ${plan.nodeTests.length} Node files, ${plan.browserTests.length} browser specs.\n`
				+ (plan.reasons[0] ? `  ${plan.reasons[0]}\n` : '')).join('') || 'No product checks selected.\n');
	}
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	writeQualityWorkflowPlan(resolve(import.meta.dirname, '..'));
}
