/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

interface JobResult {
	readonly result: string;
	readonly outputs?: Readonly<Record<string, string>>;
}

export function requireQualityWorkflowResults(results: Readonly<Record<string, JobResult>>, event: string, ref: string): void {
	const plan = results.plan;
	if (plan?.result !== 'success') throw new Error('Quality planning did not succeed.');
	const combined = plan.outputs?.combined;
	const products = JSON.parse(plan.outputs?.products ?? 'null') as string[] | null;
	if (!['true', 'false'].includes(combined ?? '') || !Array.isArray(products)
		|| new Set(products).size !== products.length || products.some(id => !PRODUCT_IDS.includes(id))) {
		throw new Error('Quality planning did not return valid scopes.');
	}
	const needsLaunch = products.length > 0 && (event === 'workflow_dispatch' || event === 'schedule' || (event === 'push' && ref === 'refs/heads/next'));
	const launch = plan.outputs?.launch ?? '';
	if (needsLaunch ? !['local', 'dispatch'].includes(launch) : launch !== '') throw new Error('Quality planning did not return a valid product launch mode.');
	for (const [name, expected] of [
		['shared', 'success'], ['dispatch', launch === 'dispatch' ? 'success' : 'skipped'],
		['product-fallback', launch === 'local' ? 'success' : 'skipped'],
	]) {
		if (results[name]?.result !== expected) {
			throw new Error(`Quality job ${name} expected ${expected}, received ${results[name]?.result ?? 'missing'}.`);
		}
	}
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	requireQualityWorkflowResults(JSON.parse(process.env.SCAPE_QUALITY_RESULTS ?? '{}') as Record<string, JobResult>,
		process.env.GITHUB_EVENT_NAME ?? '', process.env.GITHUB_REF ?? '');
}
