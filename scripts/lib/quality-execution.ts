/* SPDX-License-Identifier: AGPL-3.0-only */

import { PRODUCT_IDS } from '../../src/common/product-identities.js';
import { NODE_TEST_SHARD_IDS } from './node-test-shards.mjs';
import type { ModuleTestPlan } from './module-test-plan.ts';

function partitions(count: number, maximum: number, full: boolean): number[] {
	const length = full ? maximum : Math.min(maximum, Math.ceil(count / 100));
	return Array.from({ length }, (_, index) => index + 1);
}

/** Shared by the matrix producer, test runners and final required-check verifier. */
export function qualityExecution(plan: ModuleTestPlan) {
	const full = plan.mode === 'full';
	const work = full || plan.modules.length > 0 || plan.nodeTests.length > 0 || plan.browserTests.length > 0;
	if (plan.productGate && (!plan.modules.length || plan.modules.some(id => !PRODUCT_IDS.includes(id)))) {
		throw new Error('Invalid Quality product coverage target.');
	}
	if (plan.products.some(id => !PRODUCT_IDS.includes(id))) throw new Error('Unknown Quality product.');
	if (plan.modules.length && !plan.nodeTests.length && !plan.browserTests.length) throw new Error('Quality selected an owner with no tests.');
	const shared = plan.qualityPartition ? plan.qualityPartition === 'shared' : work && (full || !plan.productGate);
	const native = shared || (plan.qualityPartition === 'product' && plan.productGate === true && plan.modules.includes('soundscaper'));
	const includes = (...ids: string[]): boolean => shared || (!plan.qualityPartition && ids.some(id => plan.modules.includes(id)));
	const soundscaperOnly = plan.qualitySharedChecks === 'soundscaper';
	const gpu = !soundscaperOnly && (includes('framescaper', 'lightscaper')
		|| (plan.productGate === true && plan.modules.includes('lightscaper')));
	const dualOrigin = includes('soundscaper', 'framescaper');
	const links = !soundscaperOnly && includes('framescaper', 'motionscaper');
	const sites = new Set(full ? PRODUCT_IDS : plan.products);
	if (gpu || dualOrigin || links) sites.add('framescaper');
	if (gpu) sites.add('lightscaper');
	if (dualOrigin) sites.add('soundscaper');
	if (links) sites.add('motionscaper');
	const limits = plan.qualityShardLimits ?? { node: 5, browser: 3, firefox: 4 };
	for (const [value, maximum] of [[limits.node, 5], [limits.browser, 3], [limits.firefox, 6]] as const) {
		if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error('Invalid Quality shard limit.');
	}
	const node = NODE_TEST_SHARD_IDS.slice(0, full ? 5 : Math.min(limits.node, Math.ceil(plan.nodeTests.length / 300)));
	const browser = partitions(Math.max(plan.browserTests.length, Number(dualOrigin || links)), full ? 3 : limits.browser, full);
	const browserProjects = full || plan.browserTests.length > 0 ? ['chromium', 'webkit'] : browser.length > 0 ? ['chromium'] : [];
	const firefox = partitions(plan.browserTests.length, full ? 4 : limits.firefox, full);
	const browserParallel = Math.min(limits.browserParallel ?? 6, Math.max(1, 2 * browser.length));
	if (!Number.isSafeInteger(browserParallel) || browserParallel < 1) throw new Error('Invalid Quality browser concurrency.');
	const profiles = [...node.map(id => `${id}.json`), ...browser.map(id => `browser-chromium-${id}.json`),
		...gpu ? ['browser-chromium-lightscaper-gpu.json'] : []];
	return { node, browser, browserProjects, firefox, browserParallel, gpu, native, links, dualOrigin, sites: PRODUCT_IDS.filter(id => sites.has(id)), profiles };
}
