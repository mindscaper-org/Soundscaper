/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import test from 'node:test';

import {
	createSourceFile,
	isCallExpression,
	isExportDeclaration,
	isExternalModuleReference,
	isIdentifier,
	isImportDeclaration,
	isImportEqualsDeclaration,
	isStringLiteralLike,
	ScriptTarget,
	SyntaxKind,
	forEachChild,
} from 'typescript';

import { NIGHTLY_TEST_PAYLOAD_INPUTS } from '../scripts/lib/desktop-nightly-tests-staging.mjs';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '..');
const MODULE_FILE = /\.[cm]?[jt]sx?$/u;
const TEST_MODULE_DIRECTORIES = Object.freeze([
	'tests/browser',
	'tests/electron',
]);
const EXTENSION_CANDIDATES = Object.freeze([
	'.js',
	'.jsx',
	'.mjs',
	'.cjs',
	'.ts',
	'.tsx',
	'.mts',
	'.cts',
	'.json',
]);
const SOURCE_EXTENSION_SUBSTITUTIONS = Object.freeze({
	'.js': Object.freeze(['.ts', '.tsx']),
	'.jsx': Object.freeze(['.tsx']),
	'.mjs': Object.freeze(['.mts']),
	'.cjs': Object.freeze(['.cts']),
});
// readDesktopPreloadSource bundles these runtime imports from
// their maintained TypeScript owners. Audit their staged destinations too.
const PRELOAD_FIXTURE_ALIASES = Object.freeze({
	'./project-library-runtime/desktop/update-preferences.js': './update-preferences.ts',
	'./project-library-runtime/desktop/desktop-audio-codec-operation-contract.js': './desktop-audio-codec-operation-contract.ts',
	'./project-library-runtime/desktop/desktop-audio-codec-capability-contract.js': './desktop-audio-codec-capability-contract.ts',
	'./project-library-runtime/desktop/desktop-audio-stream-contract.js': './desktop-audio-stream-contract.ts',
	'./project-library-runtime/desktop/project-saving-preload.js': './project-saving-preload.ts',
	'./project-library-runtime/desktop/cpu-profile-preload.js': './cpu-profile-preload.ts',
	'./project-library-runtime/desktop/ai-denoise-preload.js': './ai-denoise-preload.ts',
	'./project-library-runtime/desktop/save-target-preload.js': './save-target-preload.ts',
	'./project-library-runtime/desktop/audiocom-authorization.js': './audiocom-authorization.ts',
	'./project-library-runtime/desktop/audiocom-links.js': './audiocom-links.ts',
	'./project-library-runtime/desktop/ara-preload.js': './ara-preload.ts',
	'./project-library-runtime/desktop/blender-preload.js': './blender-preload.ts',
	'./project-library-runtime/desktop/headless-macro-ipc.js': './headless-macro-ipc.ts',
	'./project-library-runtime/desktop/assistance-keyed-video-preload.js': './assistance-keyed-video-preload.ts',
	'./project-library-runtime/desktop/framescaper-external-display-preload.js': './framescaper-external-display-preload.ts',
});
// These audits change the staging inventory, while their repository sources stay
// fixed. Reuse parsed imports and filesystem resolution, never inventory verdicts.
const sourceImports = new Map();
const resolvedDependencies = new Map();

test('nightly payload production modules have a closed local-import graph', () => {
	const result = inspectLocalImportClosure(NIGHTLY_TEST_PAYLOAD_INPUTS);

	assert.ok(result.visited.has('scripts/lib/desktop-nightly-tests-playwright-child.mjs'));
	assert.ok(result.visited.has('scripts/lib/desktop-nightly-tests-progress-reporter.mjs'));
	assert.ok(result.visited.has('scripts/lib/browser-coverage-profile.mjs'));
	assert.ok(result.visited.has('scripts/lib/browser-dynamic-coverage-sources.mjs'));
	assert.ok(result.visited.has('scripts/lib/browser-target-coverage-state.mjs'));
	assert.ok(result.visited.has('scripts/lib/lightscaper-large-library-diagnostics-v1.ts'));
	assert.ok(result.visited.has('scripts/lib/quality-budget-config.mjs'));
	assert.ok(result.visited.has('scripts/vite-pffft-browser-shim.mjs'));
	assert.ok(result.visited.has('desktop/lightscaper-native-photo-library-scopes-current-v1.ts'));
	assert.ok(result.visited.has('desktop/lightscaper-native-photo-media-current-v1.ts'));
	assert.ok(result.visited.has('tests/helpers/lightscaper-hdr-frame-current-fixture.ts'));
	assert.ok(result.visited.has('tests/helpers/lightscaper-raster-export-process-crash-native-current.ts'));
	assert.ok(result.visited.has('scripts/quality-budget-evaluator.mjs'));
	assert.ok(result.visited.has('src/common/foundation/closed-domain-value.ts'));
	assert.ok(result.visited.has('src/lightscaper/quality/large-library-workload-v1.ts'));
	assert.ok(result.visited.has('src/common/editor/macro-script/dynamic-source-contract.js'));
	assert.ok(result.visited.has('src/common/editor/native-plugin-realtime-worklet.js'));
	assert.ok(result.visited.has('tests/helpers/aup4-database-harness.js'));
	assert.ok(result.visited.has('tests/helpers/translation-catalogs.ts'));
	assert.ok(result.visited.has('scripts/lib/editor-copy-audit-inventory.mjs'));
	assert.ok(result.visited.has('vendor/audacity-design-system/components/src/utils/roseus-colormap.ts'));
	assert.ok(result.visited.has('vendor/audacity-design-system/components/src/TimeCode/time-code-musical-context.ts'));
	assert.ok(result.visited.has('tests/helpers/framescaper-native-sidecar-fixture.ts'));
	assert.ok(result.visited.has('tests/helpers/framescaper-ordinary-animation-fixture.ts'));
	assert.ok(result.visited.has('tests/helpers/framescaper-ordinary-high-precision-image-fixture.ts'));
	assert.ok(result.visited.has('tests/helpers/interchange-reference.ts'));
	assert.ok(result.visited.has('tests/helpers/scape-archive-rewrite.js'));
	assert.ok(result.visited.has('desktop/main-file-capability-ipc.mjs'));
	assert.ok(result.visited.has('desktop/save-target-preload.ts'));
	assert.ok(result.visited.has('desktop/cpu-profile-preload.ts'));
	assert.ok(result.visited.has('desktop/ai-denoise-preload.ts'));
	assert.ok(result.visited.has('desktop/macro-batch-save.ts'));
	assert.ok(result.visited.has('desktop/desktop-video-h264-encoder.ts'));
	assert.ok(result.visited.has('desktop/ara-preload.ts'));
	assert.ok(result.visited.has('desktop/blender-preload.ts'));
	assert.ok(result.visited.has('desktop/assistance-keyed-video-preload.ts'));
	assert.ok(result.visited.has('desktop/desktop-audio-codec-operation-contract.ts'));
	assert.ok(result.visited.has('desktop/desktop-audio-codec-capability-contract.ts'));
	assert.ok(result.queryImports.some(({ specifier }) => specifier.endsWith('?worker&url')));
});

for (const [source, pattern] of [
	['tests/helpers/translation-catalogs.ts', /Unstaged local import .*translation-catalogs\.ts/u],
	['scripts/lib/editor-copy-audit-inventory.mjs', /Unstaged local import .*translation-catalogs\.ts.*editor-copy-audit-inventory\.mjs/u],
	['config/lightscaper-libraw-runtime-manifest.json', /Unstaged local import .*lightscaper-libraw-runtime-manifest\.json/u],
	['vendor/audacity-design-system/components/src/TimeCode/time-code-musical-context.ts', /Unstaged local import .*time-code-musical-context/u],
	['scripts/vite-pffft-browser-shim.mjs', /Unstaged local import .*lightscaper-image-handoff-native-fixture\.js.*vite-pffft-browser-shim\.mjs/u],
	['desktop/lightscaper-native-photo-library-scopes-current-v1.ts', /Unstaged local import .*lightscaper-native-photo-library-scopes-current-v1\.ts/u],
	['tests/helpers/lightscaper-raster-export-process-crash-native-current.ts', /Unstaged local import .*lightscaper-photo-raster-export-process-crash-current\.spec\.ts.*lightscaper-raster-export-process-crash-native-current\.ts/u],
]) {
	test(`nightly payload audit rejects omitted current browser support ${source}`, () => {
		const withoutSupport = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(input => input.source !== source);
		assert.throws(() => inspectLocalImportClosure(withoutSupport), pattern);
	});
}

test('nightly payload audit rejects an omitted photo-library diagnostic helper', () => {
	const withoutPhotoDiagnostic = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => (
		source !== 'scripts/lib/lightscaper-large-library-diagnostics-v1.ts'
	));
	assert.throws(
		() => inspectLocalImportClosure(withoutPhotoDiagnostic),
		/Unstaged local import .*lightscaper-large-library-native\.spec\.js.*lightscaper-large-library-diagnostics-v1\.ts/u,
	);
});

for (const owner of ['ara', 'blender']) {
	test(`nightly preload fixture audit rejects an omitted ${owner} runtime source`, () => {
		const withoutOwner = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => (
			source !== `desktop/${owner}-preload.ts`
		));
		assert.throws(() => inspectLocalImportClosure(withoutOwner),
			new RegExp(`Unstaged local import desktop/preload\\.mjs.*${owner}-preload\\.ts`, 'u'));
	});
}

test('nightly video fixture audit rejects an omitted H264 encoder source', () => {
	const withoutEncoder = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => (
		source !== 'desktop/desktop-video-h264-encoder.ts'
	));
	assert.throws(() => inspectLocalImportClosure(withoutEncoder),
		/Unstaged local import desktop\/desktop-video-codec-operation-contract\.ts.*desktop-video-h264-encoder\.js/u);
});

test('nightly payload audit rejects an omitted native sidecar fixture dependency', () => {
	const withoutReadLease = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => (
		source !== 'desktop/read-capability-request-lease.js'
	));
	assert.throws(
		() => inspectLocalImportClosure(withoutReadLease),
		/Unstaged local import .*file-capabilities\.js.*read-capability-request-lease\.js/u,
	);
});

test('nightly payload audit rejects an omitted spectrogram painter dependency', () => {
	const withoutColormap = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => (
		source !== 'vendor/audacity-design-system/components/src/utils/roseus-colormap.ts'
	));
	assert.throws(
		() => inspectLocalImportClosure(withoutColormap),
		/Unstaged local import .*pffft-spectrogram\.js.*roseus-colormap\.ts/u,
	);
});

test('nightly payload production-module audit rejects an unstaged local dependency', () => {
	const withoutCoveragePrefixes = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => (
		source !== 'scripts/lib/e2e-coverage-prefixes.mjs'
	));

	assert.throws(
		() => inspectLocalImportClosure(withoutCoveragePrefixes),
		/Unstaged local import .*browser-gpu-production-coverage\.mjs.*e2e-coverage-prefixes\.mjs/u,
	);
});

test('nightly preload contract aliases still require their maintained owners in the staged payload', () => {
	for (const owner of ['desktop/desktop-audio-codec-operation-contract.ts',
		'desktop/desktop-audio-codec-capability-contract.ts', 'desktop/desktop-audio-stream-contract.ts', 'desktop/save-target-preload.ts',
		'desktop/cpu-profile-preload.ts', 'desktop/ai-denoise-preload.ts', 'desktop/framescaper-external-display-preload.ts',
		'desktop/headless-macro-ipc.ts']) {
		const withoutOwner = NIGHTLY_TEST_PAYLOAD_INPUTS.filter(({ source }) => source !== owner);
		assert.throws(() => inspectLocalImportClosure(withoutOwner), error => (
			error instanceof Error && error.message.startsWith('Unstaged local import ') && error.message.includes(owner)
		));
	}
});

function inspectLocalImportClosure(inputs) {
	const pending = entryModules(inputs);
	const destinationInputs = inputs.map((input) => ({
		...input,
		sourceRoot: resolve(REPOSITORY_ROOT, input.source),
		destinationRoot: resolve(REPOSITORY_ROOT, input.destination),
	}));
	const destinations = new Map();
	const visited = new Set();
	const queryImports = [];
	for (let index = 0; index < pending.length; index += 1) {
		const sourcePath = pending[index];
		const sourceRelative = repositoryPath(sourcePath);
		if (visited.has(sourceRelative)) continue;
		visited.add(sourceRelative);
		const destinationPath = destinationOf(sourcePath);
		if (destinationPath === null) {
			throw new Error(`Unstaged nightly payload entry module ${sourceRelative}.`);
		}
		for (const specifier of importsOf(sourcePath)) {
			const queryless = withoutQueryOrFragment(specifier);
			if (queryless !== specifier) queryImports.push({ importer: sourceRelative, specifier });
			const dependency = resolveLocalDependency(sourcePath, queryless);
			const dependencyDestination = destinationOf(dependency);
			if (dependencyDestination === null) {
				throw new Error(
					`Unstaged local import ${sourceRelative} -> ${specifier} `
					+ `(${repositoryPath(dependency)}).`,
				);
			}
			assertReachableDestination({
				dependencyDestination,
				destinationPath,
				importer: sourceRelative,
				specifier,
			});
			if (MODULE_FILE.test(dependency)) pending.push(dependency);
		}
	}
	return { queryImports, visited };

	function destinationOf(sourcePath) {
		if (!destinations.has(sourcePath)) {
			destinations.set(sourcePath, stagedDestination(sourcePath, destinationInputs));
		}
		return destinations.get(sourcePath);
	}
}

function importsOf(sourcePath) {
	if (!sourceImports.has(sourcePath)) {
		const sourceFile = createSourceFile(
			sourcePath, readFileSync(sourcePath, 'utf8'), ScriptTarget.Latest, true,
		);
		sourceImports.set(sourcePath, localModuleSpecifiers(sourceFile));
	}
	return sourceImports.get(sourcePath);
}

function entryModules(inputs) {
	const paths = [];
	for (const input of inputs) {
		const source = resolve(REPOSITORY_ROOT, input.source);
		if (input.kind === 'file') {
			if (MODULE_FILE.test(source)) paths.push(source);
			continue;
		}
		if (!TEST_MODULE_DIRECTORIES.some((directory) => (
			input.destination === directory || input.destination.startsWith(`${directory}/`)
		))) continue;
		paths.push(...moduleFiles(source, input.exclude ?? new Set()));
	}
	return paths;
}

function moduleFiles(root, excludedRootNames, current = root) {
	const paths = [];
	for (const entry of readdirSync(current, { withFileTypes: true })) {
		const path = resolve(current, entry.name);
		const child = relative(root, path);
		if (!child.includes(sep) && excludedRootNames.has(entry.name)) continue;
		if (entry.isDirectory()) paths.push(...moduleFiles(root, excludedRootNames, path));
		else if (entry.isFile() && MODULE_FILE.test(entry.name)) paths.push(path);
	}
	return paths;
}

function localModuleSpecifiers(sourceFile) {
	const specifiers = [];
	visit(sourceFile);
	return specifiers;

	function visit(node) {
		if ((isImportDeclaration(node) || isExportDeclaration(node))
			&& node.moduleSpecifier !== undefined && isStringLiteralLike(node.moduleSpecifier)) {
			retain(node.moduleSpecifier.text);
		} else if (isImportEqualsDeclaration(node)
			&& isExternalModuleReference(node.moduleReference)
			&& node.moduleReference.expression !== undefined
			&& isStringLiteralLike(node.moduleReference.expression)) {
			retain(node.moduleReference.expression.text);
		} else if (isCallExpression(node) && node.arguments.length === 1
			&& isStringLiteralLike(node.arguments[0])
			&& (node.expression.kind === SyntaxKind.ImportKeyword
				|| (isIdentifier(node.expression) && node.expression.text === 'require'))) {
			retain(node.arguments[0].text);
		}
		forEachChild(node, visit);
	}

	function retain(specifier) {
		if (specifier.startsWith('./') || specifier.startsWith('../')) specifiers.push(specifier);
	}
}

function resolveLocalDependency(importer, specifier) {
	const base = resolve(importer, '..', preloadFixtureSpecifier(repositoryPath(importer), specifier));
	if (resolvedDependencies.has(base)) return resolvedDependencies.get(base);
	for (const candidate of resolutionCandidates(base)) {
		if (existsSync(candidate) && lstatSync(candidate).isFile()) {
			resolvedDependencies.set(base, candidate);
			return candidate;
		}
	}
	throw new Error(
		`Local import ${repositoryPath(importer)} -> ${specifier} does not resolve in the repository.`,
	);
}

function resolutionCandidates(base) {
	const extension = extname(base);
	const paths = [base];
	if (extension === '' || !EXTENSION_CANDIDATES.includes(extension)) {
		paths.push(...EXTENSION_CANDIDATES.map((candidate) => `${base}${candidate}`));
	}
	if (extension === '') {
		paths.push(...EXTENSION_CANDIDATES.map((candidate) => resolve(base, `index${candidate}`)));
	} else {
		for (const replacement of SOURCE_EXTENSION_SUBSTITUTIONS[extension] ?? []) {
			paths.push(`${base.slice(0, -extension.length)}${replacement}`);
		}
	}
	return paths;
}

function stagedDestination(sourcePath, inputs) {
	const destinations = new Set();
	for (const input of inputs) {
		const sourceRoot = input.sourceRoot;
		if (input.kind === 'file') {
			if (sourcePath === sourceRoot) destinations.add(input.destinationRoot);
			continue;
		}
		const child = relative(sourceRoot, sourcePath);
		if (child === '' || child === '..' || child.startsWith(`..${sep}`) || isAbsolute(child)) continue;
		if ((input.exclude ?? new Set()).has(child.split(sep)[0])) continue;
		destinations.add(resolve(input.destinationRoot, child));
	}
	if (destinations.size > 1) {
		throw new Error(`Nightly payload stages ${repositoryPath(sourcePath)} at conflicting destinations.`);
	}
	return destinations.values().next().value ?? null;
}

function assertReachableDestination({ dependencyDestination, destinationPath, importer, specifier }) {
	const expectedBase = resolve(destinationPath, '..', preloadFixtureSpecifier(importer, withoutQueryOrFragment(specifier)));
	if (resolutionCandidates(expectedBase).includes(dependencyDestination)) return;
	throw new Error(
		`Nightly payload local import ${importer} -> ${specifier} is relocated to `
		+ `${repositoryPath(dependencyDestination)}, where the staged importer cannot resolve it.`,
	);
}

function preloadFixtureSpecifier(importer, specifier) {
	return importer === 'desktop/preload.mjs' ? PRELOAD_FIXTURE_ALIASES[specifier] ?? specifier : specifier;
}

function withoutQueryOrFragment(specifier) {
	const suffix = specifier.search(/[?#]/u);
	return suffix < 0 ? specifier : specifier.slice(0, suffix);
}

function repositoryPath(path) {
	return relative(REPOSITORY_ROOT, path).split(sep).join('/');
}
