/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

function deployPredicate(job) {
	const expression = /^ {4}if: (.+)$/mu.exec(job)?.[1];
	assert.ok(expression);
	if (expression !== '>-') return expression;
	const block = /^ {4}if: >-\n((?: {6}.+\n)+)/mu.exec(job)?.[1];
	assert.ok(block);
	return block.trim().replace(/\n\s+/gu, ' ');
}

test('translation deployment requires an explicit matching-SHA main dispatch after repository Quality', async () => {
	const workflow = await readWorkflow('quality.yml');
	const deploy = extractJob(workflow, 'deploy-repository');
	assert.match(deploy, /^\s+needs: \[plan, repository\]$/mu);
	const predicate = deployPredicate(deploy);
	const sha = 'a'.repeat(40);
	for (const [event, ref, inputs, expected] of [
		['push', 'refs/heads/main', {}, true],
		['push', 'refs/heads/topic', {}, false],
		['pull_request', 'refs/heads/main', { deploy_translations: true, translation_sync_sha: sha }, false],
		['workflow_dispatch', 'refs/heads/main', {}, false],
		['workflow_dispatch', 'refs/heads/main', { deploy_translations: false, translation_sync_sha: sha }, false],
		['workflow_dispatch', 'refs/heads/main', { deploy_translations: true, translation_sync_sha: 'b'.repeat(40) }, false],
		['workflow_dispatch', 'refs/heads/topic', { deploy_translations: true, translation_sync_sha: sha }, false],
		['workflow_dispatch', 'refs/heads/main', { deploy_translations: true, translation_sync_sha: sha }, true],
	]) {
		const result = runInNewContext(`(${predicate})`, { github: { event_name: event, ref, sha }, inputs,
			needs: { plan: { result: 'success' }, repository: { result: 'success' } }, cancelled: () => false });
		assert.equal(Boolean(result), expected, `${event} ${ref} ${JSON.stringify(inputs)}`);
	}
	for (const result of ['skipped', 'failure', 'cancelled']) {
		assert.equal(runInNewContext(`(${predicate})`, { github: { event_name: 'push', ref: 'refs/heads/main', sha },
			needs: { plan: { result: 'success' }, repository: { result } }, cancelled: () => false }), false);
	}
	assert.match(workflow, /deploy_translations:\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: false/u);
});

test('a focused deploy waits only for its own qualified result and cannot publish from next', async () => {
	const workflow = await readWorkflow('quality.yml');
	const skipped = { result: 'skipped' };
	const failed = { result: 'failure' };
	const passed = { result: 'success' };
	for (const product of ['soundscaper', 'framescaper']) {
		const other = product === 'soundscaper' ? 'framescaper' : 'soundscaper';
		const job = extractJob(workflow, `deploy-${product}`);
		assert.doesNotMatch(job, new RegExp(`^\\s+needs: .*\\b${other}\\b`, 'mu'));
		const predicate = deployPredicate(job);
		for (const [result, ref, expected] of [[passed, 'main', true], [failed, 'main', false], [passed, 'next', false]]) {
			assert.equal(runInNewContext(`(${predicate})`, { github: { event_name: 'push', ref: `refs/heads/${ref}` },
				needs: { plan: passed, repository: skipped, [product]: result, [other]: failed }, cancelled: () => false }), expected);
		}
	}
});

test('the sync requests deployment of the exact commit it pushed without changing token recursion protection', async () => {
	const sync = await readWorkflow('sync-audacity-translations.yml');
	assert.match(sync, /permissions:\n\s+contents: write\n\s+actions: write/u);
	const dispatch = sync.slice(sync.indexOf('- name: Run the quality gate on the synced layer'));
	assert.match(dispatch, /if: steps\.commit\.outputs\.changed == 'true'/u);
	assert.match(dispatch, /GH_TOKEN: \$\{\{ github\.token \}\}/u);
	assert.match(dispatch, /gh workflow run quality\.yml --ref main/u);
	assert.match(dispatch, /-f deploy_translations=true/u);
	assert.match(dispatch, /-f translation_sync_sha="\$\(git rev-parse HEAD\)"/u);
});
