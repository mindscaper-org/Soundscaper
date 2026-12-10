/* SPDX-License-Identifier: AGPL-3.0-only */

import { fullQualityMatrices } from './helpers/full-quality-matrices.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test, { after } from 'node:test';
import { runInNewContext } from 'node:vm';

import {
	NODE_TEST_SHARD_IDS,
	classifyNodeTestFile,
	classifyNodeTestFiles,
	listNodeTestFiles,
	partitionNodeTestExecutionBatches,
	partitionNodeTestFiles,
	parseNodeTestSelection,
	selectNodeTestFiles,
} from '../scripts/lib/node-test-shards.mjs';
import { extractJob, readWorkflow } from './helpers/workflow-jobs.js';

const ROOT = new URL('../', import.meta.url).pathname.replace(/\/$/u, '');
const SHARDED_WORKFLOWS = ['quality-suites.yml', 'desktop-preview.yml'];
const rootTestFiles = Object.freeze(listNodeTestFiles(ROOT));
let rootPartitions;
function selectedRootTests(shard) {
	rootPartitions ??= new Map([...partitionNodeTestFiles(ROOT, rootTestFiles)]
		.map(([id, files]) => [id, Object.freeze(files)]));
	return [...(rootPartitions.get(shard) ?? [])];
}
function rootOwners() {
	return new Map([
		['common', [...selectedRootTests('common-1'), ...selectedRootTests('common-2')].sort()],
		['framescaper', selectedRootTests('framescaper')],
		['soundscaper', selectedRootTests('soundscaper')],
	]);
}

const workspaces = [];

after(() => {
	for (const workspace of workspaces) rmSync(workspace, { recursive: true, force: true });
});

test('every Node test file belongs to exactly one shard', () => {
	const everyTestFile = rootTestFiles;
	assert.ok(everyTestFile.length > 0, 'expected the suite to discover test files');

	const sharded = NODE_TEST_SHARD_IDS.flatMap((shard) => selectedRootTests(shard));
	assert.deepEqual(
		[...sharded].sort(),
		everyTestFile,
		'the shards must partition the suite: a file in none of them is a test CI silently stops running',
	);
	assert.equal(new Set(sharded).size, sharded.length, 'no test file may run in two shards');
});

test('the common execution shards partition every shared test without changing ownership', () => {
	const common = rootOwners().get('common');
	const first = selectedRootTests('common-1');
	const second = selectedRootTests('common-2');
	assert.deepEqual([...first, ...second].sort(), common);
	assert.equal(new Set([...first, ...second]).size, common.length);
	assert.ok(first.length > common.length * 0.4, 'the first shard must carry a meaningful share');
	assert.ok(second.length > common.length * 0.4, 'the second shard must carry a meaningful share');
	assert.notEqual(
		first.some((file) => basename(file) === 'production-direct-wav-security.test.js'),
		first.some((file) => basename(file) === 'audio-editor-standard-vocoder-tail.test.ts'),
		'the two measured expensive tests should run on different runners',
	);
});

test('no Node test hides in a subdirectory where no shard would find it', async () => {
	// Discovery reads tests/ itself, while config/typescript/tsconfig.tests.json includes
	// tests/**/*.test.ts. A nested test would therefore typecheck, look maintained,
	// and never be run by any job.
	const nested = (await readdir(new URL('../tests/', import.meta.url), { recursive: true, withFileTypes: true }))
		.filter((entry) => entry.isFile() && entry.parentPath !== undefined)
		.filter((entry) => /\.test\.(?:[cm]?[jt]s|[jt]sx)$/u.test(entry.name) && entry.parentPath.replace(/\/$/u, '').endsWith('/tests') === false)
		.map((entry) => `${entry.parentPath}/${entry.name}`);
	assert.deepEqual(nested, [], 'move it up into tests/, or the shards will silently stop running it');
});

test('a test is shelved with the product whose own tree it reaches into', () => {
	const shards = rootOwners();
	const named = (shard, name) => shards.get(shard).some((file) => basename(file) === name);

	assert.ok(
		named('framescaper', 'audio-editor-framescaper-capture-domain.test.ts'),
		'a test importing src/framescaper belongs to the Framescaper shard',
	);
	assert.ok(
		named('soundscaper', 'audio-editor-soundscaper-baseline.test.ts'),
		'a test importing src/soundscaper belongs to the Soundscaper shard',
	);
	assert.ok(
		named('common', 'audio-editor-mastering-sequence-capability.test.ts'),
		'a test reaching into both products is cross-product work and belongs to the shared shard',
	);
	assert.ok(
		named('common', 'quality-budgets.test.ts'),
		'a test that reaches into neither product belongs to the shared shard',
	);
});

test('shard classification does not follow the shared tree into either product', () => {
	// src/common/editor imports from both products (the lazy product bootstraps in
	// src/common/site/App.jsx, the Framescaper dialog models, the Soundscaper
	// longform workload). Following those would put every test in one shard.
	const sharedOnly = rootTestFiles.filter(
		(file) => basename(file) === 'audio-editor-clip-property-service.test.ts',
	);
	assert.equal(sharedOnly.length, 1, 'expected the shared clip-property test to exist');
	assert.equal(classifyNodeTestFile(ROOT, sharedOnly[0]), 'common');
});

test('a product reference reached only through a helper still shelves the test', () => {
	// Helpers are written in both module styles, so the closure has to see `import`
	// and `require` alike. A missed helper silently demotes the test to `common`,
	// where a Framescaper regression stops being visible in the Framescaper job.
	const root = mkdtempSync(join(tmpdir(), 'soundscaper-shard-closure-'));
	workspaces.push(root);
	mkdirSync(join(root, 'tests/helpers'), { recursive: true });
	writeFileSync(join(root, 'tests/helpers/imported.ts'), "export { thing } from '../../src/framescaper/thing.ts';\n");
	writeFileSync(join(root, 'tests/helpers/required.js'), "module.exports = require('../../src/framescaper/other.js');\n");

	for (const [name, source] of [
		['imports.test.ts', "import { thing } from './helpers/imported.ts';\n"],
		['requires.test.js', "const helper = require('./helpers/required.js');\n"],
	]) {
		writeFileSync(join(root, 'tests', name), source);
		assert.equal(classifyNodeTestFile(root, join(root, 'tests', name)), 'framescaper', name);
	}
	const expected = ['imports.test.ts', 'requires.test.js'].map(name => join(root, 'tests', name));
	assert.deepEqual(selectNodeTestFiles(root, { shard: 'framescaper' }), expected);
	assert.deepEqual(selectNodeTestFiles(root), expected);
});

test('one classification reads shared cyclic helpers once and keeps each product closure separate', (context) => {
	const root = mkdtempSync(join(tmpdir(), 'soundscaper-shard-shared-helpers-'));
	workspaces.push(root);
	mkdirSync(join(root, 'tests/helpers'), { recursive: true });
	const shared = join(root, 'tests/helpers/shared.js');
	const cycle = join(root, 'tests/helpers/cycle.js');
	const exclusive = join(root, 'tests/helpers/exclusive.js');
	writeFileSync(shared, "import './cycle.js'; export { thing } from '../../src/framescaper/thing.ts';\n");
	writeFileSync(cycle, "import './shared.js';\n");
	writeFileSync(exclusive, "export { other } from '../../src/soundscaper/other.ts';\n");
	writeFileSync(join(root, 'tests/first.test.js'), "import './helpers/shared.js'; import './helpers/exclusive.js';\n");
	writeFileSync(join(root, 'tests/second.test.js'), "import './helpers/shared.js';\n");
	const reads = new Map();
	const originalRead = fs.readFileSync;
	context.mock.method(fs, 'readFileSync', (path, ...options) => {
		reads.set(path, (reads.get(path) ?? 0) + 1);
		return originalRead(path, ...options);
	});
	syncBuiltinESMExports();
	try {
		const classified = classifyNodeTestFiles(root);
		assert.deepEqual(classified.get('common').map((file) => basename(file)), ['first.test.js']);
		assert.deepEqual(classified.get('framescaper').map((file) => basename(file)), ['second.test.js']);
		assert.deepEqual(classified.get('soundscaper'), []);
		for (const path of [shared, cycle, exclusive]) assert.equal(reads.get(path), 1, path);
	} finally {
		context.mock.restoreAll();
		syncBuiltinESMExports();
	}
	writeFileSync(shared, "export { thing } from '../../src/soundscaper/thing.ts';\n");
	assert.deepEqual(classifyNodeTestFiles(root).get('soundscaper').map((file) => basename(file)), ['first.test.js', 'second.test.js']);
	assert.equal(classifyNodeTestFile(root, join(root, 'tests/second.test.js')), 'soundscaper');
});

test('the shard selection CLI accepts the shard ids and refuses anything else', () => {
	assert.deepEqual(parseNodeTestSelection([]), { shard: null });
	for (const shard of NODE_TEST_SHARD_IDS) {
		assert.deepEqual(parseNodeTestSelection([`--shard=${shard}`]), { shard });
	}
	assert.throws(() => parseNodeTestSelection(['--shard=common']), /Unknown test shard/u);
	assert.throws(() => parseNodeTestSelection(['--shard=everything']), /Unknown test shard/u);
	assert.throws(() => parseNodeTestSelection(['--stripe=1/4']), /Unknown test selection argument/u);
});

test('the real-time desktop protocol probe runs outside the parallel Node batch', () => {
	const ordinaryFirst = '/repository/tests/ordinary-first.test.js';
	const realTime = '/repository/tests/desktop-parallel-stack-protocol.test.ts';
	const ordinaryLast = '/repository/tests/ordinary-last.test.ts';
	assert.deepEqual(
		partitionNodeTestExecutionBatches([ordinaryFirst, realTime, ordinaryLast]),
		[[realTime], [ordinaryFirst, ordinaryLast]],
		'a saturated parallel suite must not leave scheduler pressure behind for the audio-protocol probe',
	);
	assert.deepEqual(partitionNodeTestExecutionBatches([realTime]), [[realTime]]);

	const discovered = rootTestFiles.filter(
		(file) => basename(file) === 'desktop-parallel-stack-protocol.test.ts',
	);
	assert.equal(discovered.length, 1, 'the real-time protocol probe must remain discoverable');
	const shard = NODE_TEST_SHARD_IDS.find((id) => selectedRootTests(id).includes(discovered[0]));
	assert.ok(shard, 'the real-time protocol probe must belong to a shard');
	const selected = selectedRootTests(shard);
	const batches = partitionNodeTestExecutionBatches(selected);
	assert.deepEqual(batches.flat().sort(), [...selected].sort(), 'batching must retain every selected test exactly once');
	assert.deepEqual(batches[0], discovered, 'the discovered real-time protocol probe must be the first singleton');
});

test('the archived Electron progress test runs alone before the parallel Node batch', () => {
	const progress = '/repository/tests/desktop-nightly-tests-progress-archive.test.ts';
	const ordinary = '/repository/tests/ordinary.test.js';
	assert.deepEqual(partitionNodeTestExecutionBatches([ordinary, progress]), [[progress], [ordinary]]);
	const selected = selectedRootTests('common-1');
	const batches = partitionNodeTestExecutionBatches(selected);
	const discovered = selected.find((file) => basename(file) === basename(progress));
	assert.ok(discovered);
	assert.ok(batches.some((batch) => batch.length === 1 && batch[0] === discovered));
	assert.deepEqual(batches.flat().sort(), [...selected].sort());
});

test('the full-size HDR boundary fixture runs alone without changing shard ownership', () => {
	const ordinaryFirst = '/repository/tests/ordinary-first.test.js';
	const boundary = '/repository/tests/lightscaper-hdr-frame-handoff-current.test.ts';
	const ordinaryLast = '/repository/tests/ordinary-last.test.ts';
	assert.deepEqual(
		partitionNodeTestExecutionBatches([ordinaryFirst, boundary, ordinaryLast]),
		[[boundary], [ordinaryFirst, ordinaryLast]],
		'the real above-64MiB native proof must retain its deadline without parallel CPU pressure',
	);
	const discovered = listNodeTestFiles(ROOT).filter((file) => basename(file) === basename(boundary));
	assert.equal(discovered.length, 1, 'the full-size HDR fixture must remain discoverable');
	assert.equal(classifyNodeTestFile(ROOT, discovered[0]), 'common', 'the handoff retains its cross-product owner');
	const shards = NODE_TEST_SHARD_IDS.filter((shard) => selectNodeTestFiles(ROOT, { shard }).includes(discovered[0]));
	assert.deepEqual(shards, ['common-2'], 'scheduling must preserve the existing execution shard');
	const selected = selectNodeTestFiles(ROOT, { shard: shards[0] });
	const batches = partitionNodeTestExecutionBatches(selected);
	assert.deepEqual(batches.flat().sort(), [...selected].sort(), 'every selected test must still run exactly once');
	const boundaryBatch = batches.findIndex((batch) => batch.includes(discovered[0]));
	assert.deepEqual(batches[boundaryBatch], discovered, 'the actual HDR fixture must be a singleton');
	assert.ok(boundaryBatch < batches.length - 1, 'the fixture must finish before the parallel batch starts');
});

test('the Electron CPU profiling test runs alone before the parallel Node batch', () => {
	const name = 'desktop-cpu-profiling-panel.test.ts';
	const probe = rootTestFiles.find((file) => basename(file) === name);
	assert.ok(probe);
	const ordinary = '/repository/tests/ordinary.test.js';
	assert.deepEqual(partitionNodeTestExecutionBatches([ordinary, probe]), [[probe], [ordinary]]);
});

for (const workflowName of SHARDED_WORKFLOWS) {
	test(`${workflowName} runs one job per shard and no more`, async () => {
		const job = extractJob(fullQualityMatrices(await readWorkflow(workflowName)), 'tests');
		let shardKind = 'module-shard';
		if (workflowName === 'quality-suites.yml') {
			const matrix = /shard: \[([^\]]+)\]/u.exec(job)?.[1];
			assert.ok(matrix);
			assert.deepEqual(matrix.split(',').map(entry => entry.trim()), NODE_TEST_SHARD_IDS.slice(0, 5));
		} else {
			const expression = /shard: \$\{\{ (.+) \}\}/u.exec(job)?.[1];
			assert.ok(expression);
			const shards = event_name => runInNewContext(expression, { github: { event_name }, fromJSON: JSON.parse });
			assert.deepEqual(shards('schedule'), ['common-1', 'common-2', 'soundscaper']);
			assert.deepEqual(shards('workflow_dispatch'), [...NODE_TEST_SHARD_IDS]);
			assert.deepEqual(shards('push'), [...NODE_TEST_SHARD_IDS]);
			shardKind = '$TEST_SHARD_KIND';
		}
		assert.ok(job.includes(`--${shardKind}=\${{ matrix.shard }} --require-linux-native`),
			`${workflowName} must turn native prerequisite skips into failures`);
		const boostProvision = 'node scripts/ci-provision-framescaper-boost.mjs';
		assert.match(
			job,
			/if: steps\.test-prerequisites\.outputs\.boost == 'true'\s+run: node scripts\/ci-provision-framescaper-boost\.mjs/u,
			`${workflowName} must provision the pinned Boost closure for the selected native consumers`,
		);
		assert.ok(
			job.indexOf(boostProvision) < job.indexOf('npm run test'),
			`${workflowName} must provision Boost before requiring native tests`,
		);
	});
}

test('the Electron protocol test shard restores its native binary before running', async () => {
	const testFile = 'desktop-parallel-stack-protocol.test.ts';
	const shard = NODE_TEST_SHARD_IDS.find((id) => selectedRootTests(id)
		.some((file) => basename(file) === testFile));
	assert.ok(shard, `${testFile} must belong to a Node test shard`);
	const job = extractJob(await readWorkflow('quality-suites.yml'), 'tests');
	const restore = /- name: Restore Electron binary for the desktop protocol test\n([\s\S]*?)(?=\n\s+- name:|$)/u.exec(job)?.[0];
	assert.ok(restore, 'the Quality test job must restore the Electron binary');
	assert.match(restore, /if: steps\.test-prerequisites\.outputs\.electron == 'true'/u);
	assert.match(restore, /node --import \.\/scripts\/ci-github-release-fetch\.mjs node_modules\/electron\/install\.js/u);
	assert.ok(job.indexOf(restore) < job.indexOf('npm run test:shard'));
});

test('the tagged stable workflow also runs every execution shard once', async () => {
	const job = extractJob(await readWorkflow('soundscaper-stable-1.yml'), 'tests');
	const shards = [...job.matchAll(/^\s+- shard: ([\w-]+)$/gmu)].map((match) => match[1]);
	assert.deepEqual(shards.sort(), [...NODE_TEST_SHARD_IDS].sort());
});
