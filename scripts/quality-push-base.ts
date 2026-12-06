/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

const commit = /^(?!0{40}$)[a-f0-9]{40}$/u;

export function selectQualityPushBase(before: string, head: string, successful: readonly string[],
	isAncestor: (base: string, tip: string) => boolean): string | null {
	if (!commit.test(before) || !commit.test(head) || !isAncestor(before, head)) return null;
	return successful.find(sha => commit.test(sha) && isAncestor(sha, before)) ?? null;
}

export interface QualityVerification {
	readonly sha: string;
	readonly full: boolean;
	readonly products: readonly string[];
}

export function selectQualityScopeBases(before: string, head: string, verified: readonly QualityVerification[],
	isAncestor: (base: string, tip: string) => boolean): Record<string, string | null> {
	const ancestors = new Map<string, boolean>();
	const isVerifiedAncestor = (base: string, tip: string): boolean => {
		const key = `${base}:${tip}`;
		const result = ancestors.get(key) ?? isAncestor(base, tip);
		ancestors.set(key, result);
		return result;
	};
	return Object.fromEntries(['repository', ...PRODUCT_IDS].map(scope => [scope,
		selectQualityPushBase(before, head, verified.filter(row => row.full || row.products.includes(scope))
			.map(row => row.sha), isVerifiedAncestor),
	]));
}

interface WorkflowRun {
	readonly id: number;
	readonly head_sha: string;
	readonly head_repository: { readonly full_name: string } | null;
	readonly head_branch: string;
	readonly event: string;
}

interface WorkflowJob { readonly name: string; readonly conclusion: string | null }

export function verifiedQualityProducts(jobs: readonly WorkflowJob[], productionPush: boolean): string[] {
	const passed = new Set(jobs.filter(job => job.conclusion === 'success').map(job => job.name));
	return PRODUCT_IDS.filter(id => passed.has(`${id} / Coverage`)
		&& (!productionPush || !['soundscaper', 'framescaper'].includes(id) || passed.has(`Deploy ${id} / Publish`)));
}

export function verifiedQualityRun(sha: string, jobs: readonly WorkflowJob[], succeeded: boolean, productionPush: boolean): QualityVerification {
	return { sha, full: succeeded && jobs.some(job => job.name === 'Coverage' && job.conclusion === 'success'),
		products: verifiedQualityProducts(jobs, productionPush) };
}

function verifiedBranchRuns(repo: string, branch: string, isEligible: (sha: string) => boolean): QualityVerification[] {
	const query = <T>(endpoint: string, filters: readonly string[]): T => JSON.parse(execFileSync('gh',
		['api', '--method', 'GET', endpoint, ...filters], { encoding: 'utf8', maxBuffer: 8 * 1024 ** 2 })) as T;
	const endpoint = `repos/${repo}/actions/workflows/quality.yml/runs`;
	const filters = ['-f', `branch=${branch}`];
	// A scheduled qualification cannot certify that a previously failed production
	// deploy reached its site. Branch pushes on main also verify publication.
	const events = branch === 'main' ? ['push'] : ['push', 'workflow_dispatch', 'schedule'];
	const trusted = (row: WorkflowRun): boolean => row.head_repository?.full_name === repo && row.head_branch === branch
		&& events.includes(row.event) && commit.test(row.head_sha) && isEligible(row.head_sha);
	const projection = ['--jq', '[.workflow_runs[] | {id, head_sha, head_repository: {full_name: .head_repository.full_name}, head_branch, event}]'];
	const green = query<WorkflowRun[]>(endpoint, [...filters, '-f', 'status=success', '-F', 'per_page=25', ...projection]);
	const recent = query<WorkflowRun[]>(endpoint, [...filters, '-F', 'per_page=12', ...projection]);
	const succeeded = new Set(green.map(run => run.id));
	const candidates = [...new Map([...recent, ...green].map(run => [run.id, run])).values()].sort((a, b) => b.id - a.id);
	const verified: QualityVerification[] = [];
	for (const run of candidates) {
		if (!trusted(run)) continue;
		const jobs = query<WorkflowJob[]>(`repos/${repo}/actions/runs/${run.id}/jobs`,
			['-F', 'per_page=100', '--jq', '[.jobs[] | {name, conclusion}]']);
		const result = verifiedQualityRun(run.head_sha, jobs, succeeded.has(run.id), branch === 'main');
		verified.push(result);
		// Every older scope already has a verified ancestor if the combined gate
		// passed. Newer per-product results above it can still avoid repeated work.
		if (result.full) break;
	}
	return verified;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const { GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: branch, GITHUB_SHA: head, SCAPE_PUSH_BEFORE: before, GITHUB_OUTPUT: output } = process.env;
	if (!repo || !branch || !head || !before || !output) throw new Error('Missing Quality push context.');
	let verified: QualityVerification[] = [];
	const isAncestor = (ancestor: string, tip: string): boolean =>
		spawnSync('git', ['merge-base', '--is-ancestor', ancestor, tip]).status === 0;
	const validPush = commit.test(before) && commit.test(head) && isAncestor(before, head);
	try {
		if (validPush) verified = verifiedBranchRuns(repo, branch, candidate => isAncestor(candidate, before));
	} catch {
		process.stderr.write('Quality run history unavailable.\n');
	}
	const bases = selectQualityScopeBases(before, head, verified, isAncestor);
	// This identifies the push's changed files while next has no shared baseline.
	// It does not certify anything about the previous revision.
	const bootstrapBase = validPush && branch === 'next' && bases.repository === null ? before : '';
	appendFileSync(output, `bases=${JSON.stringify(bases)}\nbootstrap_base=${bootstrapBase}\n`);
	process.stdout.write(`Verified Quality baselines: ${JSON.stringify(bases)}.\n`);
}
