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

test('translation deployment requires an exact matching-SHA dispatch and the combined coverage result', async () => {
	const workflow = await readWorkflow('quality.yml');
	const deploy = extractJob(workflow, 'deploy-repository');
	assert.match(deploy, /^\s+needs: \[plan, coverage\]$/mu);
	const predicate = deployPredicate(deploy);
	const sha = 'a'.repeat(40);
	const needs = { plan: { result: 'success', outputs: { combined: 'true' } }, coverage: { result: 'success' } };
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
			needs, cancelled: () => false });
		assert.equal(Boolean(result), expected, `${event} ${ref} ${JSON.stringify(inputs)}`);
	}
	const push = { github: { event_name: 'push', ref: 'refs/heads/main', sha }, cancelled: () => false };
	assert.equal(runInNewContext(`(${predicate})`, { ...push,
		needs: { ...needs, plan: { result: 'success', outputs: { combined: 'false' } } } }), false);
	for (const result of ['failure', 'skipped', 'cancelled']) {
		assert.equal(runInNewContext(`(${predicate})`, { ...push, needs: { ...needs, coverage: { result } } }), false);
	}
	assert.equal(runInNewContext(`(${predicate})`, { ...push, needs, cancelled: () => true }), false);
	assert.match(workflow, /deploy_translations:\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: false/u);
});

test('a focused deploy waits for shared checks and its own product result on main', async () => {
	const workflow = await readWorkflow('quality.yml');
	for (const product of ['soundscaper', 'framescaper']) {
		const job = extractJob(workflow, `deploy-${product}`);
		assert.match(job, /^\s+needs: \[plan, shared\]$/mu);
		const predicate = deployPredicate(job);
		for (const [products, ref, shared, sharedSuite, expected] of [
			[[product], 'main', 'success', 'false', true], [[], 'main', 'success', 'false', false],
			[[product], 'topic', 'success', 'false', false], [[product], 'main', 'failure', 'false', false],
			[[product], 'main', 'success', 'true', false],
		]) {
			assert.equal(runInNewContext(`(${predicate})`, { github: { event_name: 'push', ref: `refs/heads/${ref}` },
				needs: { plan: { result: 'success', outputs: { shared: sharedSuite, products: JSON.stringify(products) } }, shared: { result: shared } },
				cancelled: () => false, fromJSON: JSON.parse, contains: (values, id) => values.includes(id) }), expected);
		}
	}
	const reusable = await readWorkflow('quality-deploy.yml');
	assert.match(extractJob(reusable, 'qualify'), /SCAPE_QUALITY_PRODUCTS: .*inputs.product.*\n.*wait-products/u);
	const publish = extractJob(reusable, 'publish');
	assert.match(publish, /needs: qualify/u);
	assert.match(publish, /needs.qualify.result == 'success'/u);
});

test('translation sync requests reduced automatic Quality using its workflow token', async () => {
	const sync = await readWorkflow('sync-audacity-translations.yml');
	assert.match(sync, /permissions:\n\s+contents: write\n\s+actions: write/u);
	const dispatch = sync.slice(sync.indexOf('- name: Run the quality gate on the synced layer'));
	assert.match(dispatch, /if: steps\.commit\.outputs\.changed == 'true'/u);
	assert.match(dispatch, /GH_TOKEN: \$\{\{ github\.token \}\}/u);
	assert.match(dispatch, /gh workflow run quality\.yml --ref main/u);
	assert.match(dispatch, /-f qualify_all_products=false/u);
	assert.doesNotMatch(dispatch, /-f deploy_translations=true/u);
});
