/* SPDX-License-Identifier: AGPL-3.0-only */

import { PRODUCT_IDS } from '../../src/common/product-identities.js';
import type { RepositoryModulePlan } from './check-module-repository.ts';
import { matchesModulePattern, type ModulePolicy } from './module-policy.ts';
import type { ModuleTestSuite } from './module-test-suites.ts';
import { MOTION_LINK_SPECS } from './motion-link-browser-specs.mjs';

const motionLinks = new Set(MOTION_LINK_SPECS.map(file => `tests/browser/${file}`));

/** Ordinary specs have one execution owner. Dedicated links and native checks run in Shared. */
export function distributeQualityPlan(plan: RepositoryModulePlan, policy: ModulePolicy, inventory: readonly ModuleTestSuite[]): Map<string, RepositoryModulePlan> {
	const rows = new Map([...PRODUCT_IDS, 'shared'].map(id => [id, {
		nodeTests: [] as string[], browserTests: [] as string[], sites: new Set<string>(id === 'shared' ? [] : [id]),
	}]));
	const files = new Map(inventory.flatMap(suite => suite.files.map(file => [file, suite] as const)));
	for (const file of plan.nodeTests) {
		const products = files.get(file)?.modules.filter(id => PRODUCT_IDS.includes(id)) ?? [];
		rows.get(products.length === 1 ? products[0]! : 'shared')!.nodeTests.push(file);
	}
	for (const file of plan.browserTests) {
		if (motionLinks.has(file)) continue;
		const declarations = (policy.browserTests ?? []).filter(target => target.files.some(pattern => matchesModulePattern(file, pattern)));
		const precise = declarations.filter(target => !target.fallbackOrigins);
		const targets = precise.length ? precise : declarations;
		const products = new Set(targets.flatMap(target => target.products));
		for (const id of files.get(file)?.modules ?? []) if (PRODUCT_IDS.includes(id)) products.add(id);
		const preferred = targets.flatMap(target => target.qualityProducts ?? []);
		const eligible = preferred.length ? new Set(preferred) : products;
		const owners = PRODUCT_IDS.filter(id => eligible.has(id));
		// Keep product-named workflows with their product. Other declared specs
		// use the first eligible origin, which also supplies Playwright's base URL.
		const owner = owners.find(id => file.startsWith(`tests/browser/${id}-`)) ?? owners[0] ?? 'shared';
		const row = rows.get(owner)!;
		row.browserTests.push(file);
		for (const id of targets.length ? targets.flatMap(target => target.products) : PRODUCT_IDS) row.sites.add(id);
	}
	const result = new Map<string, RepositoryModulePlan>();
	for (const [id, { nodeTests, browserTests, sites }] of rows) {
		if (id !== 'shared' && !nodeTests.length && !browserTests.length) continue;
		result.set(id, { ...plan, mode: 'focused', modules: id === 'shared' ? [] : [id], productGate: undefined,
			qualityPartition: id === 'shared' ? 'shared' : 'product',
			qualityShardLimits: id === 'soundscaper' ? { node: 1, browser: 3, firefox: 6, browserParallel: 2 }
				: id === 'shared' ? { node: 1, browser: 1, firefox: 1, browserParallel: 1 }
					: { node: 1, browser: 3, firefox: 1, browserParallel: 1 },
			products: [...sites], nodeTests, browserTests });
	}
	return result;
}
