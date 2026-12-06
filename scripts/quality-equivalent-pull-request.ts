/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync, spawnSync } from 'node:child_process';

interface RepositoryIdentity { readonly id: number }
interface BranchRef { readonly ref: string; readonly sha: string; readonly repo: RepositoryIdentity | null }
interface QualityPullRequestRun {
	readonly id: number;
	readonly event: string;
	readonly status: string;
	readonly conclusion: string | null;
	readonly head_sha: string;
	readonly head_repository: RepositoryIdentity | null;
	readonly pull_requests: readonly { readonly head: BranchRef; readonly base: BranchRef }[];
}

const activeStatuses = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);
const revision = /^(?!0{40}$)[a-f0-9]{40}$/u;

export function equivalentPullRequestRun(runs: readonly QualityPullRequestRun[], repositoryId: number, head: string,
	qualifiesExactTree: (base: string) => boolean): number | undefined {
	if (!Number.isSafeInteger(repositoryId) || repositoryId < 1 || !revision.test(head)) return undefined;
	return runs.find(run => run.event === 'pull_request' && run.head_sha === head && run.head_repository?.id === repositoryId
		&& Number.isSafeInteger(run.id) && run.id > 0
		&& (activeStatuses.has(run.status) || (run.status === 'completed' && run.conclusion === 'success'))
		&& run.pull_requests.some(pull => pull.head.repo?.id === repositoryId && pull.base.repo?.id === repositoryId
			&& pull.head.ref === 'next' && pull.head.sha === head && pull.base.ref === 'main'
			&& revision.test(pull.base.sha) && qualifiesExactTree(pull.base.sha)))?.id;
}

export function findEquivalentNextPullRequest(root: string, repository: string, repositoryId: number, head: string,
	requiresFullGate: (base: string) => boolean): number | undefined {
	try {
		const runs = JSON.parse(execFileSync('gh', ['api', '--method', 'GET', `repos/${repository}/actions/workflows/quality.yml/runs`,
			'-f', 'event=pull_request', '-f', `head_sha=${head}`, '-F', 'per_page=20',
			'--jq', '[.workflow_runs[] | {id,event,status,conclusion,head_sha,head_repository,pull_requests}]'],
		{ cwd: root, encoding: 'utf8', timeout: 15_000 })) as QualityPullRequestRun[];
		return equivalentPullRequestRun(runs, repositoryId, head, base => {
			// With the advertised PR base already in next, its synthetic merge
			// commit has the same tree as the head checked out by this push.
			const sameTree = spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: root }).status === 0;
			return sameTree && requiresFullGate(base);
		});
	} catch {
		process.stderr.write('Equivalent pull request Quality could not be verified. Continuing this push.\n');
		return undefined;
	}
}
