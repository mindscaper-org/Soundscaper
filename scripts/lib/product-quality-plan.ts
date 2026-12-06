/* SPDX-License-Identifier: AGPL-3.0-only */

import { MOTION_LINK_SPECS } from './motion-link-browser-specs.mjs';
import { PRODUCT_IDS } from '../../src/common/product-identities.js';
import { forwardModuleClosure, reverseModuleClosure, type ModuleDependencyGraph } from './module-dependency-graph.ts';
import { matchesModulePattern, ownerOfModulePath } from './module-policy.ts';
import type { ModuleTestPlan, ModuleTestPlanOptions } from './module-test-plan.ts';

// App.jsx selects exactly one of these entrypoints at build time. Other paths
// into the shared shell (including new entries) must keep the complete gate.
const productEntries = new Set([
	'src/soundscaper/ui/SoundscaperAudioEditorBootstrap.tsx', 'src/framescaper/ui/FramescaperAudioEditorBootstrap.tsx',
	'src/common/editor/ui/FramescaperSuccessorBootstrap.tsx', 'src/lightscaper/ui/LightscaperBootstrap.tsx',
	'src/motionscaper/MotionscaperBootstrap.tsx',
]);

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();
const product = (id: string | undefined): id is string => !!id && PRODUCT_IDS.includes(id);
const matches = (file: string, rules: readonly string[] = []): boolean => rules.some(rule => matchesModulePattern(file, rule));

function changedOwners(options: ModuleTestPlanOptions, graphs: readonly ModuleDependencyGraph[]): Map<string, string[]> | null {
	const { changedPaths, policy, base } = options;
	if (!base || !changedPaths.length) return null;
	const ownership = new Map<string, string[]>();
	for (const file of changedPaths) {
		if (matches(file, policy.globalInputs) || graphs.some(graph => graph.unresolved.has(file))) return null;
		const owner = ownerOfModulePath(policy, file)?.id;
		if (owner === 'handbook' && /^(?:docs\/|handbook\/src\/content\/docs\/).*\.mdx?$/u.test(file)) {
			ownership.set(file, ['handbook']);
			continue;
		}
		if (file.startsWith('src/') && /\.[cm]?[jt]sx?$/u.test(file) && product(owner)) {
			ownership.set(file, [owner]);
			continue;
		}
		// A change to a dedicated link workflow qualifies both endpoints. When
		// one editor changes, its own scope still runs the dedicated link workflow.
		if (MOTION_LINK_SPECS.some(name => file === `tests/browser/${name}`)) {
			ownership.set(file, ['framescaper', 'motionscaper']);
			continue;
		}
		if (/^tests\/browser\/dual-origin\/[^/]+\.spec\.[jt]sx?$/u.test(file)) {
			ownership.set(file, ['framescaper', 'soundscaper']);
			continue;
		}
		if (!/^tests\/(?:browser\/)?[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file)) return null;
		// Membership includes the base suite, so deleting an import or a whole
		// test cannot erase a shared coverage obligation.
		const owners = policy.modules.filter(module => matches(file, module.nodeTests) || matches(file, module.browserTests)).map(module => module.id);
		for (const target of policy.browserTests ?? []) if (matches(file, target.files)) owners.push(...target.modules);
		const products = owners.filter(product);
		if (!products.length || (base.has(file) && products.length !== owners.length)) return null;
		ownership.set(file, sorted(products));
	}
	return ownership;
}

function productConsumers(options: ModuleTestPlanOptions, consumers: ReadonlySet<string>): string[] {
	const affected = new Set<string>();
	for (const file of consumers) {
		const owner = ownerOfModulePath(options.policy, file)?.id;
		if (product(owner)) affected.add(owner);
		if (file === 'src/common/editor/ui/FramescaperSuccessorBootstrap.tsx') affected.add('framescaper');
	}
	return [...affected];
}

/** Whole-product renderer checks. Every selected owner must pass its own inherited coverage floors. */
export function productQualityPlan(options: ModuleTestPlanOptions, graphs: readonly ModuleDependencyGraph[], scope?: string): ModuleTestPlan | null {
	const { changedPaths, policy, nodeTests, browserTests } = options;
	const ownership = changedOwners(options, graphs);
	if (!ownership) return null;
	const affected = new Set([...ownership.values()].flat().filter(product));
	if (!affected.size) return null;

	for (const graph of graphs) {
		const dependencies = forwardModuleClosure(graph, changedPaths);
		for (const file of dependencies) if (graph.unresolved.has(file)) return null;
		const impacted = reverseModuleClosure(graph, changedPaths, productEntries);
		const gatedEditorSources = forwardModuleClosure(graph, [...productEntries].filter(entry => impacted.has(entry)));
		for (const file of impacted) {
			if (!/^(src|desktop|native|functions)\//u.test(file)) continue;
			if (graph.unresolved.has(file)) return null;
			if (product(ownerOfModulePath(policy, file)?.id) || productEntries.has(file)) continue;
			if (!file.startsWith('src/common/editor/') || !gatedEditorSources.has(file)) return null;
		}
	}
	const consumers = new Set(graphs.flatMap(graph => [...reverseModuleClosure(graph, changedPaths)]));
	for (const id of productConsumers(options, consumers)) affected.add(id);
	if (scope) {
		if (!affected.has(scope)) return null;
		affected.clear();
		affected.add(scope);
	}
	const documentation = [...ownership.values()].some(ids => ids.includes('handbook'));
	const owners = policy.modules.filter(module => affected.has(module.id) || (documentation && module.id === 'handbook'));
	const selectedNode = nodeTests.filter(file => options.unownedNodeTests?.has(file) || consumers.has(file) || owners.some(module => matches(file, module.nodeTests)));
	const sites = new Set(affected);
	const selectedBrowser = browserTests.filter(file => {
		if (MOTION_LINK_SPECS.some(name => file === `tests/browser/${name}`)) return false;
		const declarations = (policy.browserTests ?? []).filter(target => matches(file, target.files));
		// Product declarations describe the actual sites. A broad shared archive
		// pattern can also match the product's name (e.g. "*scape*.spec.js").
		const productTargets = declarations.filter(target => !target.fallbackOrigins);
		const targets = productTargets.length ? productTargets : declarations;
		const fileOwners = policy.modules.filter(module => matches(file, module.browserTests));
		if (targets.length && !consumers.has(file) && !fileOwners.some(module => affected.has(module.id))
			&& !targets.some(target => (scope ? target.qualityProducts ?? target.products : target.products).some(id => affected.has(id)))) return false;
		// An unclassified browser workflow may visit any origin. Keep the case
		// and serve all products until its origins have been declared.
		for (const id of targets.length ? targets.flatMap(target => target.products) : PRODUCT_IDS) sites.add(id);
		return true;
	});
	return { mode: 'focused', productGate: true, modules: sorted(affected), products: sorted(sites),
		nodeTests: sorted(selectedNode), browserTests: sorted(selectedBrowser),
		reasons: [`Run complete affected product suites and enforce coverage for ${sorted(affected).join(', ')}.`] };
}

/** Scope related edits together using both dependency graphs, including removed consumers. */
export function splitProductQualityPlans(options: ModuleTestPlanOptions, graphs: readonly ModuleDependencyGraph[],
	combined = productQualityPlan(options, graphs)): Map<string, ModuleTestPlan> | null {
	const ownership = changedOwners(options, graphs);
	if (!combined || !ownership) return null;
	const groups = new Map<string, string[]>();
	for (const [file, ids] of ownership) {
		const key = ids.join(',');
		const files = groups.get(key) ?? [];
		files.push(file);
		groups.set(key, files);
	}
	const groupsWithConsumers = [...groups].map(([ids, files]) => ({ files, owners: new Set([...ids.split(','),
		...graphs.flatMap(graph => productConsumers(options, reverseModuleClosure(graph, files))),
	]) }));
	const results = new Map<string, ModuleTestPlan>();
	for (const id of combined.modules) {
		const changedPaths = groupsWithConsumers.filter(group => group.owners.has(id) || group.owners.has('handbook')).flatMap(group => group.files);
		const scoped = productQualityPlan({ ...options, changedPaths }, graphs, id);
		if (!scoped) return null;
		results.set(id, scoped);
	}
	return results;
}
