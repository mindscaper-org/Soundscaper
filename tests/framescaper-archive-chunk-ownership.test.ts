/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import test from 'node:test';
import { transformSync } from 'esbuild';

import { chunkGroupForModulePath } from '../scripts/lib/build-chunk-groups.mjs';
import {
	dynamicRelativeImports,
	REACHABILITY_PLACED_TARGETS,
	staticRelativeDependencies,
} from './helpers/eager-chunk-group-crossings.ts';

const SOURCE_REBIND_OWNER = 'framescaper-source-rebind';
const IMAGE_ARCHIVE_OWNER = 'framescaper-timeline-images';
const ARCHIVE_MODULE_OWNERS = [
	['editor-multicamera-source-rebind-sequence', SOURCE_REBIND_OWNER],
	['editor-project-visual-source-rebind', SOURCE_REBIND_OWNER],
	['editor-project-finishing-source-rebind', SOURCE_REBIND_OWNER],
	['editor-project-assistance-source-rebind', SOURCE_REBIND_OWNER],
	['editor-project-openfx-source-rebind', SOURCE_REBIND_OWNER],
	['editor-project-source-rebind', SOURCE_REBIND_OWNER],
	['editor-project-timeline-image-source-rebind', SOURCE_REBIND_OWNER],
	['editor-scape-asset-import-finishing', IMAGE_ARCHIVE_OWNER],
	['editor-scape-assets-finishing', IMAGE_ARCHIVE_OWNER],
	['editor-scape-assets', IMAGE_ARCHIVE_OWNER],
	['editor-scape-native', IMAGE_ARCHIVE_OWNER],
] as const;

function dependencies(path: string): readonly string[] {
	const code = transformSync(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
		loader: 'ts', format: 'esm',
	}).code;
	assert.deepEqual(dynamicRelativeImports(code), path === 'src/framescaper/editor-scape-native.ts'
		? ['./editor-scape-image-reopen.ts'] : [], path);
	return staticRelativeDependencies(code).map(specifier => posix.normalize(posix.join(dirname(path), specifier)));
}

test('Frame archive and identity rebind modules retain their exact chunk owners', () => {
	for (const [leaf, owner] of ARCHIVE_MODULE_OWNERS) {
		const path = `src/framescaper/${leaf}.ts`;
		for (const separator of ['/', '\\']) {
			assert.equal(chunkGroupForModulePath(path.replaceAll('/', separator)), owner, path);
			for (const foreign of [path + '.foreign', path.replace(/\.ts$/u, '-future.ts'), path.replace('/editor-', '/internal/editor-')]) {
				assert.notEqual(chunkGroupForModulePath(foreign.replaceAll('/', separator)), owner, foreign);
			}
		}
		assert.equal(REACHABILITY_PLACED_TARGETS.has(path), false, path);
		for (const target of dependencies(path)) {
			assert.notEqual(chunkGroupForModulePath(target), null, `${path} must retain an owned dependency: ${target}`);
			assert.doesNotMatch(target, /Bootstrap|runtime-selection|selected-finishing-authoring-controller/u);
		}
	}
	assert.equal(chunkGroupForModulePath('src/framescaper/editor-selected-finishing-authoring-controller.ts'),
		'framescaper-finishing-actions');
	assert.equal(chunkGroupForModulePath('src/framescaper/editor-scape-image-reopen.ts'), null);
	const renderAuthority = 'src/framescaper/editor-native-render-plan-authority.ts';
	for (const separator of ['/', '\\']) {
		assert.equal(chunkGroupForModulePath(renderAuthority.replaceAll('/', separator)), 'framescaper-project-foundations');
		assert.notEqual(chunkGroupForModulePath(renderAuthority.replaceAll('/', separator)), IMAGE_ARCHIVE_OWNER);
		for (const foreign of [renderAuthority + '.foreign', renderAuthority.replace('.ts', '-future.ts'),
			renderAuthority.replace('/editor-', '/internal/editor-')]) {
			assert.notEqual(chunkGroupForModulePath(foreign.replaceAll('/', separator)), 'framescaper-project-foundations', foreign);
		}
	}
});

test('archive and rebind extensions share a chunk with their base dependencies', () => {
	for (const [from, to, owner] of [
		['editor-project-timeline-image-source-rebind', 'editor-project-finishing-source-rebind', SOURCE_REBIND_OWNER],
		['editor-scape-asset-import-timeline-image', 'editor-scape-asset-import-finishing', IMAGE_ARCHIVE_OWNER],
		['editor-scape-assets-timeline-image', 'editor-scape-assets-finishing', IMAGE_ARCHIVE_OWNER],
		['editor-scape-assets', 'editor-scape-assets-timeline-image-current', IMAGE_ARCHIVE_OWNER],
		['editor-scape-assets-timeline-image-current', 'editor-scape-assets-timeline-image', IMAGE_ARCHIVE_OWNER],
		['editor-scape-native', 'editor-scape-assets', IMAGE_ARCHIVE_OWNER],
	] as const) {
		const source = `src/framescaper/${from}.ts`;
		const target = `src/framescaper/${to}.ts`;
		assert.ok(dependencies(source).includes(target), `${source} must actually import ${target}`);
		assert.equal(chunkGroupForModulePath(source), owner, source);
		assert.equal(chunkGroupForModulePath(target), owner, target);
	}
});
