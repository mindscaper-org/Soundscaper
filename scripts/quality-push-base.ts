/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const commit = /^(?!0{40}$)[a-f0-9]{40}$/u;

export function selectQualityPushBase(before: string, head: string, successful: readonly string[],
	isAncestor: (base: string, tip: string) => boolean): string | null {
	if (!commit.test(before) || !commit.test(head) || !isAncestor(before, head)) return null;
	return successful.find(sha => commit.test(sha) && isAncestor(sha, before)) ?? null;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
	const { GITHUB_REPOSITORY: repo, GITHUB_REF_NAME: branch, GITHUB_SHA: head, SCAPE_PUSH_BEFORE: before, GITHUB_OUTPUT: output } = process.env;
	if (!repo || !branch || !head || !before || !output) throw new Error('Missing Quality push context.');
	let base: string | null = null;
	try {
		// Only green branch runs of this workflow on the same repository and branch
		// can certify the intervening tree. A bounded lookup miss costs one full run.
		const rows = execFileSync('gh', ['api', '--method', 'GET', `repos/${repo}/actions/workflows/quality.yml/runs`,
			'-f', `branch=${branch}`, '-f', 'status=success', '-F', 'per_page=100',
			'--jq', '.workflow_runs[] | select(.event == "push" or .event == "workflow_dispatch" or .event == "schedule") | [.head_repository.full_name, .head_branch, .head_sha] | @tsv'], { encoding: 'utf8' });
		const successful = rows.trimEnd().split('\n').map(line => line.split('\t'))
			.flatMap(([repository, ref, sha]) => repository === repo && ref === branch && sha ? [sha] : []);
		base = selectQualityPushBase(before, head, successful, (ancestor, tip) =>
			spawnSync('git', ['merge-base', '--is-ancestor', ancestor, tip]).status === 0);
	} catch {
		process.stderr.write('Quality run history unavailable. Selecting the complete gate.\n');
	}
	appendFileSync(output, `base=${base ?? 'full'}\n`);
	process.stdout.write(base ? `Comparing this push with verified commit ${base}.\n` : 'No verified push base. Selecting the complete gate.\n');
}
