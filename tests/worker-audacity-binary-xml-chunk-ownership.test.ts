/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

import { workerChunkGroups } from '../scripts/lib/build-chunk-workers.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CODEC = 'src/common/editor/audacity-binary-xml.js';
const VALUES = 'src/common/editor/audacity-binary-xml-values.ts';
const OWNER = 'audacity-binary-xml-worker';

function matchingOwners(path: string): readonly string[] {
	return workerChunkGroups.filter(group => group.test instanceof RegExp && group.test.test(path))
		.map(group => String(group.name));
}

function sourceTree(path: string): ts.SourceFile {
	return ts.createSourceFile(path, readFileSync(resolve(ROOT, path), 'utf8'), ts.ScriptTarget.Latest, true);
}

test('the typed Audacity XML codec has its own exact worker owner on native paths', () => {
	for (const prefix of ['', '/checkout/', 'C:\\checkout\\']) for (const leaf of [CODEC, VALUES]) {
		const path = prefix + leaf;
		assert.deepEqual(matchingOwners(path), [OWNER], path);
		assert.deepEqual(matchingOwners(path.replaceAll('/', '\\')), [OWNER], path);
	}
});

test('the XML codec owner refuses database, protocol, text parser and filename neighbors', () => {
	for (const path of [
		CODEC + '.extra', CODEC.replace('audacity-binary-xml', 'foreign-audacity-binary-xml'),
		'src/framescaper/audacity-binary-xml.js', 'src/common/editor/audacity-binary-xml.ts',
		'src/common/editor/aup4-worker.js', 'src/common/editor/aup4-database.js',
		'src/common/editor/aup3-database.ts', 'src/common/editor/aup4-worker-snapshot.js',
		'src/common/editor/aup4-conversion.js', 'node_modules/saxes/saxes.js',
	]) {
		assert.ok(!matchingOwners(path).includes(OWNER), path);
		assert.ok(!matchingOwners(path.replaceAll('/', '\\')).includes(OWNER), path);
	}
});

test('the codec has no runtime imports that could initialize an importing worker entry', () => {
	const dependencies = new Set<string>();
	function visit(node: ts.Node): void {
		if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
			assert.ok(ts.isStringLiteral(node.moduleSpecifier));
			dependencies.add(node.moduleSpecifier.text);
		}
		if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
			|| (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
			dependencies.add(node.getText());
		}
		ts.forEachChild(node, visit);
	}
	visit(sourceTree(CODEC));
	assert.deepEqual([...dependencies], ['./audacity-binary-xml-values.ts']);
	dependencies.clear();
	visit(sourceTree(VALUES));
	assert.equal(dependencies.size, 0, 'The codec and its values must remain dependency-closed.');
});

test('both database generations and import/save consumers use the actual typed XML codec', () => {
	for (const name of ['aup3-database.ts', 'aup4-database.js', 'aup4-conversion.js', 'aup4-worker-snapshot.js']) {
		const path = 'src/common/editor/' + name;
		const imports = sourceTree(path).statements.filter(ts.isImportDeclaration)
			.filter(statement => ts.isStringLiteral(statement.moduleSpecifier)
				&& statement.moduleSpecifier.text === './audacity-binary-xml.js');
		assert.equal(imports.length, 1, path);
	}
	const entryImports = sourceTree('src/common/editor/aup4-worker.js').statements.filter(ts.isImportDeclaration)
		.map(statement => ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : '');
	for (const name of ['aup4-database.js', 'aup4-conversion.js', 'aup4-worker-snapshot.js']) {
		assert.ok(entryImports.includes('./' + name), `${name} must remain an actual AUP4 worker consumer`);
	}
});

test('the nonrecursive codec split preserves earlier semantic owners and bounded chunk sizes', () => {
	const group = workerChunkGroups.find(candidate => candidate.name === OWNER);
	assert.ok(group);
	assert.equal(group.includeDependenciesRecursively, false);
	assert.equal(group.minSize, 0);
	assert.equal(group.maxSize, 400_000);
	assert.equal(group.priority, 96);
	assert.deepEqual(workerChunkGroups.slice(0, 6).map(candidate => candidate.name), [
		'vendor-midi-synth-worker', 'vendor-hashes-worker', 'vendor-sqlite-worker', 'vendor-xml-worker', 'editor-effect-contracts-worker', 'editor-video-contracts-worker',
	]);
	for (const earlier of workerChunkGroups.slice(0, 6)) assert.equal(earlier.maxSize, 400_000);
});

test('database vocabulary stays outside the worker dispatcher alongside its inert codec', () => {
	const cores = workerChunkGroups.filter(candidate => candidate.name === 'editor-audacity-project-core-worker');
	assert.equal(cores.length, 1);
	const [core] = cores;
	assert.ok(core);
	const fallback = workerChunkGroups.find(candidate => candidate.tags?.includes('$initial'));
	assert.ok(fallback && Number(fallback.priority) < Number(core.priority));
	for (const name of ['aup3-database.ts', 'aup4-database.js', 'aup4-profile.ts', 'aup4-conversion.js', 'wavpack/pcm.js']) {
		const path = `src/common/editor/${name}`;
		assert.deepEqual(matchingOwners(path), ['editor-audacity-project-core-worker']);
		assert.deepEqual(matchingOwners(path.replaceAll('/', '\\')), ['editor-audacity-project-core-worker']);
	}
	assert.deepEqual(matchingOwners(CODEC), [OWNER]);
	assert.deepEqual(matchingOwners('src/common/editor/aup4-worker.js'), []);
	assert.equal(core.includeDependenciesRecursively, true);
	assert.equal(core.maxSize, 400_000);
	assert.ok(Number(core.priority) < 96, 'Explicit inert XML and effect owners take precedence over the core closure.');
});
