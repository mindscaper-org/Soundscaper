/* SPDX-License-Identifier: AGPL-3.0-only */

/**
 * The packaged application ships no `src/` tree and no TypeScript loader, so a
 * staged desktop source that retains a `.ts` specifier crashes packaged main.
 * These are the WP-5.0.0 acceptance checks for that guard: the staged tree
 * carries no TypeScript specifier, every `#desktop-runtime/*` alias resolves on
 * both sides of staging, and a deliberately reintroduced `.ts` import fails
 * staging rather than reaching a package.
 */

import assert from 'node:assert/strict';
import { access, cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
	DESKTOP_RUNTIME_PACKAGE_IMPORTS,
	stageDesktopApplicationSources,
} from '../scripts/lib/desktop-project-library-runtime.mjs';
import { compileDesktopRuntimeTestFixture } from '../scripts/lib/node-test-desktop-runtime-fixture.ts';
import {
	assertDesktopProductPackageIsolation,
	desktopProductRuntimePackageImports,
} from '../scripts/lib/desktop-product-package-files.mjs';
import {
	collectApplicationDesktopRuntimeReferences,
	collectDesktopProductRuntimeClosure,
} from '../scripts/lib/desktop-product-runtime-staging.mjs';
import { stageTracktionDesktopApplication } from '../scripts/lib/tracktion-desktop-staging.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TYPESCRIPT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"][^'"]*\.[cm]?tsx?['"]/u;

test('the staged desktop tree carries no TypeScript specifier and resolves every runtime alias', async (context) => {
	const temporaryRoot = await mkdtemp(join(tmpdir(), 'scape-staged-guard-'));
	context.after(() => rm(temporaryRoot, { recursive: true, force: true }));
	const runtimeRoot = join(temporaryRoot, 'runtime');
	const applicationDesktopRoot = join(temporaryRoot, 'application', 'desktop');
	await compileDesktopRuntimeTestFixture({ repositoryRoot: ROOT, outputRoot: runtimeRoot });
	const stagedRuntime = await stageDesktopApplicationSources({
		desktopSourceRoot: join(ROOT, 'desktop'),
		applicationDesktopRoot,
		runtimeRoot,
		productId: 'soundscaper',
	});
	await stageTracktionDesktopApplication(join(ROOT, 'desktop'), applicationDesktopRoot);

	const stagedFiles = await listFilesRecursively(applicationDesktopRoot);
	assert.match(await readFile(join(applicationDesktopRoot, 'main.mjs'), 'utf8'), /soundscaper-tracktion-app/u);
	assert.match(await readFile(join(applicationDesktopRoot, 'tracktion-project-library.mjs'), 'utf8'),
		/registerSoundscaperDesktopProjectLibraryMainIpc/u);
	const libraryPreload = await readFile(join(applicationDesktopRoot, 'tracktion-project-library-preload.cjs'), 'utf8');
	assert.match(libraryPreload, /soundscaperProjectLibraryDesktop/u);
	assert.match(libraryPreload, /soundscaperProjectRecoveryDesktop/u);
	const linkedMedia = await readFile(join(applicationDesktopRoot, 'tracktion-linked-media.mjs'), 'utf8');
	assert.match(linkedMedia, /loadLinkedAudioOriginal/u);
	assert.doesNotMatch(linkedMedia, /chooseLinkedVideoOriginal/u);
	assert.match(await readFile(join(applicationDesktopRoot, 'tracktion-linked-media-preload.cjs'), 'utf8'), /soundscaperLinkedMediaDesktop/u);
	assert.doesNotMatch(await readFile(join(applicationDesktopRoot, 'tracktion-preload.cjs'), 'utf8'),
		/videoKeying:|assistance:operation:encode-keyed-video/u,
		'Soundscaper must omit the Framescaper alpha-video preload capability');
	assert.equal(stagedRuntime.files.includes('desktop/assistance-keyed-video-service.js'), false);
	for (const retired of ['native-audio-helper-adapter', 'native-audio-session-service', 'native-helper-service', 'native-realtime-broker']) {
		assert.equal(stagedRuntime.files.includes(`desktop/${retired}.js`), false, `${retired} belongs to the legacy audio route`);
	}
	assert.equal(await readFile(join(applicationDesktopRoot, 'blender/soundscaper_blender.py'), 'utf8'),
		await readFile(join(ROOT, 'desktop/blender/soundscaper_blender.py'), 'utf8'),
		'the desktop package must carry the installable Blender receiver');
	await assertRuntimeReachability({
		productId: 'soundscaper', applicationDesktopRoot, runtimeRoot, stagedRuntime,
	});
	await access(join(applicationDesktopRoot, 'nightly-tests-window.mjs'));
	assert.doesNotThrow(() => assertDesktopProductPackageIsolation(
		'soundscaper', stagedFiles.map((name) => `desktop/${name}`),
	), 'Soundscaper staging must not carry Framescaper-owned application files');
	for (const name of stagedFiles) {
		if (!/\.[cm]?js$/u.test(name)) continue;
		const staged = await readFile(join(applicationDesktopRoot, name), 'utf8');
		assert.doesNotMatch(staged,
			/framescaperDesktop|framescaper:v1:|FRAMESCAPER_WEB_VCR_|registerDesktopVideoCodecs|createDesktopLinkedVideoLocatorRuntime/u,
			`staged ${name} must not carry a callable Framescaper surface`);
		assert.doesNotMatch(staged, TYPESCRIPT_SPECIFIER, `staged ${name} must not import a TypeScript specifier`);
	}

	const repositoryPackage = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
	assert.deepEqual(
		Object.keys(repositoryPackage.imports),
		Object.keys(DESKTOP_RUNTIME_PACKAGE_IMPORTS),
		'the repository package-imports aliases must mirror the staged desktop aliases exactly',
	);
	const soundscaperImports = desktopProductRuntimePackageImports(
		'soundscaper', DESKTOP_RUNTIME_PACKAGE_IMPORTS,
	);
	assert.deepEqual(Object.keys(soundscaperImports), [
		'#desktop-runtime/bundled-native-plugins', '#desktop-runtime/bundled-plugin-resources',
		'#desktop-runtime/bundled-plugin-factory-data', '#desktop-runtime/plugin-midi-events',
		'#desktop-runtime/helper-contract',
	]);
	for (const [alias, target] of Object.entries(soundscaperImports)) {
		assert.match(target, /^\.\/desktop\/project-library-runtime\//u, `${alias} must resolve to a compiled runtime member`);
		await access(join(applicationDesktopRoot, '..', target));
	}
	await writeFile(join(applicationDesktopRoot, '..', 'package.json'), JSON.stringify({ type: 'module', imports: soundscaperImports }));
	const payload = await import(pathToFileURL(join(applicationDesktopRoot, 'soundscaper-professional-native-payload.mjs')).href);
	assert.equal(typeof payload.describeSoundscaperProfessionalNativePayload, 'function');
	for (const [alias, target] of Object.entries(DESKTOP_RUNTIME_PACKAGE_IMPORTS)) {
		assert.match(target, /^\.\/desktop\/project-library-runtime\//u, `${alias} must resolve to a compiled runtime member`);
		await access(join(ROOT, repositoryPackage.imports[alias]));
	}
	for (const retired of [
		'preload.mjs',
		'native-audio-device-job.js',
		'native-audio-helper-process.js',
		'native-audio-helper-registration.mjs',
		'native-helper-persistent-audio-job.js',
		'native-helper-realtime-job.js',
		'project-library-fallback-role-witnesses.js',
		'project-library-source-bearing-smoke.js',
	]) {
		await assert.rejects(access(join(applicationDesktopRoot, retired)), { code: 'ENOENT' });
	}
	const framescaperDesktopRoot = join(temporaryRoot, 'framescaper-application', 'desktop');
	const framescaperRuntime = await stageDesktopApplicationSources({
		desktopSourceRoot: join(ROOT, 'desktop'),
		applicationDesktopRoot: framescaperDesktopRoot,
		runtimeRoot,
		productId: 'framescaper',
	});
	await assert.rejects(access(join(framescaperDesktopRoot, 'soundscaper-project-library-sandbox-preload.cjs')), { code: 'ENOENT' });
	await assert.rejects(access(join(framescaperDesktopRoot, 'tracktion-project-library-preload.cjs')), { code: 'ENOENT' });
	assert.deepEqual(framescaperRuntime.files.filter((file) => file.startsWith('desktop/soundscaper-delivery-')), []);
	await assert.rejects(access(join(framescaperDesktopRoot, 'soundscaper-delivery-restart-smoke.mjs')), { code: 'ENOENT' });
	assert.equal(framescaperRuntime.files.includes('desktop/soundscaper-project-library-main-ipc.js'), false);
	assert.ok(framescaperRuntime.files.includes('desktop/framescaper-project-library-main-ipc.js'));
	assert.ok(framescaperRuntime.files.includes('desktop/native-audio-session-service.js'));
	await access(join(framescaperDesktopRoot, 'native-audio-helper-process.js'));
	assert.match(await readFile(join(framescaperDesktopRoot, 'preload.mjs'), 'utf8'),
		/assistance:operation:encode-keyed-video/u,
		'Framescaper must bundle its authenticated alpha-video preload capability');
	assert.ok(framescaperRuntime.files.includes('desktop/assistance-keyed-video-service.js'));
	await assertRuntimeReachability({
		productId: 'framescaper', applicationDesktopRoot: framescaperDesktopRoot,
		runtimeRoot, stagedRuntime: framescaperRuntime,
	});
	await access(join(framescaperDesktopRoot, 'nightly-tests-window.mjs'));

	const reintroducedRoot = join(temporaryRoot, 'desktop-reintroduced');
	await cp(join(ROOT, 'desktop'), reintroducedRoot, { recursive: true });
	await writeFile(join(reintroducedRoot, 'reintroduced-typescript-import.js'),
		"import { createUnreportedVideoSourceCharacteristics } from '../src/common/editor/video-source-characteristics.ts';\n");
	await assert.rejects(() => stageDesktopApplicationSources({
		desktopSourceRoot: reintroducedRoot,
		applicationDesktopRoot: join(temporaryRoot, 'application-reintroduced', 'desktop'),
		runtimeRoot,
	}), /retained a TypeScript import/u, 'the staging guard must fail on a reintroduced TypeScript import');
});

async function assertRuntimeReachability({
	productId, applicationDesktopRoot, runtimeRoot, stagedRuntime,
}) {
	const [completeRuntimeFiles, stagedFiles] = await Promise.all([
		listFilesRecursively(runtimeRoot), listFilesRecursively(applicationDesktopRoot),
	]);
	const runtimeRoots = await collectApplicationDesktopRuntimeReferences({
		applicationRoot: applicationDesktopRoot,
		applicationFiles: stagedFiles.filter((name) => !name.startsWith('project-library-runtime/')),
		completeFiles: completeRuntimeFiles,
		runtimePackageImports: desktopProductRuntimePackageImports(
			productId, DESKTOP_RUNTIME_PACKAGE_IMPORTS,
		),
	});
	const reachableRuntime = await collectDesktopProductRuntimeClosure({
		compiledRoot: runtimeRoot, completeFiles: completeRuntimeFiles,
		rootFiles: runtimeRoots, productId,
	});
	assert.deepEqual(stagedRuntime.files, reachableRuntime,
		'every staged runtime member must be reachable from a retained application import or authenticated loader path');
}

async function listFilesRecursively(root, relativeRoot = '') {
	const entries = await readdir(join(root, relativeRoot), { withFileTypes: true });
	const files = [];
	for (const entry of entries) {
		const relativePath = relativeRoot ? `${relativeRoot}/${entry.name}` : entry.name;
		if (entry.isDirectory()) files.push(...await listFilesRecursively(root, relativePath));
		else if (entry.isFile()) files.push(relativePath);
	}
	return files.sort();
}
