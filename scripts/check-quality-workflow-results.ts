/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PRODUCT_IDS } from '../src/common/product-identities.js';

interface JobResult {
	readonly result: string;
	readonly outputs?: Readonly<Record<string, string>>;
}

export function requireQualityWorkflowResults(results: Readonly<Record<string, JobResult>>): void {
	const plan = results.plan;
	if (plan?.result !== 'success') throw new Error('Quality planning did not succeed.');
	const repository = plan.outputs?.repository;
	const products = JSON.parse(plan.outputs?.products ?? 'null') as string[] | null;
	if (!['true', 'false'].includes(repository ?? '') || !Array.isArray(products)
		|| products.some(id => !PRODUCT_IDS.includes(id)) || (repository === 'true' && products.length > 0)) {
		throw new Error('Quality planning did not return valid scopes.');
	}
	const selected = new Set(repository === 'true' ? ['repository'] : ['shared', ...products]);
	for (const name of ['repository', 'shared', ...PRODUCT_IDS]) {
		const expected = selected.has(name) ? 'success' : 'skipped';
		if (results[name]?.result !== expected) {
			throw new Error(`Quality job ${name} expected ${expected}, received ${results[name]?.result ?? 'missing'}.`);
		}
	}
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
	requireQualityWorkflowResults(JSON.parse(process.env.SCAPE_QUALITY_RESULTS ?? '{}') as Record<string, JobResult>);
}
