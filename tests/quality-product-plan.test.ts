/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { buildModuleGraph } from '../scripts/lib/module-dependency-graph.ts';
import { parseModulePolicy } from '../scripts/lib/module-policy.ts';
import { productQualityPlan, splitProductQualityPlans } from '../scripts/lib/product-quality-plan.ts';
import { qualityExecution } from '../scripts/lib/quality-execution.ts';

const ids = ['soundscaper', 'framescaper', 'lightscaper', 'motionscaper'];
const policy = parseModulePolicy({ schemaVersion: 1, modules: ids.map(id => ({ id, products: [id],
	sourcePrefixes: [`src/${id}/`], nodeTests: [`tests/${id}-*.test.ts`], browserTests: [`tests/browser/${id}-*.spec.ts`] })),
	browserTests: [...ids.map(id => ({ files: [`tests/browser/${id}-*.spec.ts`], modules: [id], products: [id] })),
		{ files: ['tests/browser/linked.spec.ts'], modules: ['framescaper', 'motionscaper'], products: ['framescaper', 'motionscaper'] }] });
const nodeTests = ids.map(id => `tests/${id}-unit.test.ts`).concat('tests/shared-consumer.test.ts');
const browserTests = ids.map(id => `tests/browser/${id}-editor.spec.ts`).concat('tests/browser/linked.spec.ts');
const catalog = 'src/lightscaper/catalog.ts';
const current = new Map([...nodeTests, ...browserTests, catalog, 'src/motionscaper/layer.ts'].map(path => [path, '']));
const base = new Map(current).set('tests/shared-consumer.test.ts', "import '../src/lightscaper/catalog.ts';");
const graphs = [buildModuleGraph(current), buildModuleGraph(base)];
function select(changedPaths: string[], snapshot = current) {
	return productQualityPlan({ policy, changedPaths, current: snapshot, base, nodeTests, browserTests }, [buildModuleGraph(snapshot), graphs[1]!]);
}

test('a catalog push selects its complete owner and previously importing tests', () => {
	const plan = select([catalog, 'tests/lightscaper-unit.test.ts']);
	assert.deepEqual(plan?.modules, ['lightscaper']);
	assert.deepEqual(plan?.products, ['lightscaper']);
	assert.deepEqual(plan?.nodeTests, ['tests/lightscaper-unit.test.ts', 'tests/shared-consumer.test.ts']);
	assert.deepEqual(plan?.browserTests, ['tests/browser/lightscaper-editor.spec.ts']);
});

test('one push unions products, cross-product workflows and reverse production consumers', () => {
	const plan = select([catalog, 'src/motionscaper/layer.ts']);
	assert.deepEqual(plan?.modules, ['lightscaper', 'motionscaper']);
	assert.deepEqual(plan?.products, ['framescaper', 'lightscaper', 'motionscaper']);
	assert.ok(plan?.browserTests.includes('tests/browser/linked.spec.ts'));
	const consumer = new Map(current).set('src/framescaper/link.ts', "import '../lightscaper/catalog.ts';");
	assert.ok(select([catalog], consumer)?.browserTests.includes('tests/browser/framescaper-editor.spec.ts'));
});

test('independent product checks exclude sibling tests and retain cross-product consumers', () => {
	const changes = [catalog, 'src/motionscaper/layer.ts', 'src/framescaper/link.ts'];
	const snapshot = new Map(current).set(changes[2]!, '');
	const plans = splitProductQualityPlans({ policy, changedPaths: changes, current: snapshot, base, nodeTests, browserTests },
		[buildModuleGraph(snapshot), graphs[1]!]);
	assert.deepEqual(plans?.get('lightscaper')?.nodeTests, ['tests/lightscaper-unit.test.ts', 'tests/shared-consumer.test.ts']);
	assert.deepEqual(plans?.get('lightscaper')?.browserTests, ['tests/browser/lightscaper-editor.spec.ts']);
	assert.deepEqual(plans?.get('motionscaper')?.browserTests, ['tests/browser/linked.spec.ts', 'tests/browser/motionscaper-editor.spec.ts']);
	assert.deepEqual(plans?.get('framescaper')?.browserTests, ['tests/browser/framescaper-editor.spec.ts', 'tests/browser/linked.spec.ts']);
	assert.equal(plans?.has('soundscaper'), false);
});

test('product splitting retains the conservative fallback for shared changes', () => {
	assert.equal(splitProductQualityPlans({ policy, changedPaths: [catalog, 'src/common/editor/engine.ts'],
		current, base, nodeTests, browserTests }, graphs), null);
});

test('a fixture origin does not assign an unrelated browser workflow to that product', () => {
	const motionBrowser = 'tests/browser/motionscaper-editor.spec.ts';
	const configured = parseModulePolicy({ ...policy, browserTests: policy.browserTests!.map(target => target.modules[0] === 'motionscaper'
		? { ...target, products: ['framescaper', 'motionscaper'], qualityProducts: ['motionscaper'] } : target) });
	const path = 'src/framescaper/link.ts';
	const snapshot = new Map(current).set(path, '');
	const plans = splitProductQualityPlans({ policy: configured, changedPaths: [path, 'src/motionscaper/layer.ts'],
		current: snapshot, base, nodeTests, browserTests }, [buildModuleGraph(snapshot), graphs[1]!]);
	assert.ok(!plans?.get('framescaper')?.browserTests.includes(motionBrowser));
	assert.ok(plans?.get('framescaper')?.browserTests.includes('tests/browser/linked.spec.ts'));
	assert.ok(plans?.get('motionscaper')?.products.includes('framescaper'));
});

test('a linked editor spec exercises its peer without selecting the peer’s whole product suite', () => {
	const path = 'src/motionscaper/layer.ts';
	const link = 'tests/browser/motionscaper-linked-editors.spec.ts';
	const snapshot = new Map(current).set(link, "import '../../src/motionscaper/layer.ts';");
	const graph = buildModuleGraph(snapshot);
	const options = { policy, changedPaths: [path], current: snapshot, base: snapshot, nodeTests, browserTests };
	const plans = splitProductQualityPlans(options, [graph]);
	assert.deepEqual([...plans!.keys()], ['motionscaper']);
	const run = qualityExecution(plans!.get('motionscaper')!);
	assert.equal(run.links, true);
	assert.ok(run.sites.includes('framescaper'));
	assert.deepEqual([...splitProductQualityPlans({ ...options, changedPaths: [link] }, [graph])!.keys()], ['framescaper', 'motionscaper']);
});

test('global, shared, native, unknown and unresolved changes cannot enter a product gate', () => {
	for (const path of ['package-lock.json', 'scripts/codec.mjs', 'src/common/editor/engine.ts', 'native/lightscaper-codec/codec.cc', 'unowned.bin']) {
		assert.equal(select([catalog, path]), null, path);
	}
	assert.equal(select([catalog], new Map(current).set(catalog, 'void import(variable);')), null);
});

test('entrypoints outside the gated editor bootstrap retain the complete gate', () => {
	const shared = new Map(current).set('src/common/site/landing.ts', "import '../../lightscaper/catalog.ts';");
	assert.equal(select([catalog], shared), null);
	const independentEntry = new Map(current)
		.set('src/lightscaper/ui/LightscaperBootstrap.tsx', "import '../catalog.ts';")
		.set('src/common/editor/standalone.ts', "import '../../lightscaper/catalog.ts';");
	assert.equal(select([catalog], independentEntry), null);
	const broken = new Map(current).set('src/lightscaper/host.ts', "import './catalog.ts'; void import(target);");
	assert.equal(select([catalog], broken), null);
});

test('specific browser origin contracts take precedence over a shared module’s fallback origins', () => {
	const shared = { files: ['tests/browser/*editor.spec.ts'], modules: ['soundscaper'], products: ids, fallbackOrigins: true };
	const configured = parseModulePolicy({ ...policy, browserTests: [...policy.browserTests!, shared] });
	const result = productQualityPlan({ policy: configured, changedPaths: [catalog], current, base, nodeTests, browserTests }, graphs);
	assert.deepEqual(result?.browserTests, ['tests/browser/lightscaper-editor.spec.ts']);
	assert.deepEqual(result?.products, ['lightscaper']);
});

test('accompanying engineering prose keeps its Node obligations without expanding a product push to every site', () => {
	const handbook = { id: 'handbook', sourcePrefixes: ['docs/'], nodeTests: ['tests/docs.test.ts'], products: [], independent: false };
	const result = productQualityPlan({ policy: { ...policy, modules: [...policy.modules, handbook] },
		changedPaths: [catalog, 'docs/architecture/catalog.md'], current, base, nodeTests: [...nodeTests, 'tests/docs.test.ts'], browserTests }, graphs);
	assert.deepEqual(result?.modules, ['lightscaper']);
	assert.ok(result?.nodeTests.includes('tests/docs.test.ts'));
});
