/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';

import { resolveNativeAddonPayloadTarget } from './native-addon-payload-manifest.mjs';

export async function stageTracktionDesktopApplication(sourceRoot, applicationRoot) {
	const stagedImports = stagedDesktopImports(resolve(sourceRoot));
	await build({
		entryPoints: {
			main: join(sourceRoot, 'tracktion-main.ts'),
			'tracktion-utility-process': join(sourceRoot, 'tracktion-utility-process.ts'),
		},
		outdir: applicationRoot,
		outExtension: { '.js': '.mjs' },
		bundle: true,
		splitting: true,
		chunkNames: 'tracktion-[name]-[hash]',
		platform: 'node',
		format: 'esm',
		target: 'node26',
		external: ['electron', 'electron/*'],
		plugins: [stagedImports],
	});
	await stageTracktionEditorServices(sourceRoot, applicationRoot, [stagedImports]);
}

function stagedDesktopImports(desktopRoot) {
	return {
		name: 'staged-desktop-imports',
		setup(build) {
			build.onResolve({ filter: /^\.\/(?:constants\.js|freesound-integration\.js|protocol\.js|save-targets\.js|tracktion-installed-plugin-registration\.mjs)$/ },
				(args) => args.resolveDir === desktopRoot ? { path: args.path, external: true } : undefined);
		},
	};
}

export async function stageTracktionEditorServices(sourceRoot, outputRoot, plugins = []) {
	await build({
		entryPoints: ['tracktion-project-library.ts', 'tracktion-linked-media.ts', 'tracktion-cross-product-document.ts']
			.map(file => join(sourceRoot, file)),
		outdir: outputRoot,
		outExtension: { '.js': '.mjs' },
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: 'node24',
		external: ['electron', 'electron/*'],
		plugins,
	});
	const preloads = {
		'tracktion-project-library-preload': join(sourceRoot, 'soundscaper-project-library-sandbox-preload.ts'),
		'tracktion-assistance-preload': join(sourceRoot, 'tracktion-assistance-sandbox-preload.ts'),
		'tracktion-ara-preload': join(sourceRoot, 'tracktion-ara-sandbox-preload.ts'),
		'tracktion-blender-preload': join(sourceRoot, 'tracktion-blender-sandbox-preload.ts'),
		'tracktion-shell-preload': join(sourceRoot, 'tracktion-shell-sandbox-preload.ts'),
		'tracktion-delivery-preload': join(sourceRoot, 'tracktion-delivery-sandbox-preload.ts'),
	};
	await build({
		entryPoints: preloads,
		outdir: outputRoot,
		outExtension: { '.js': '.cjs' },
		bundle: true,
		platform: 'node',
		format: 'cjs',
		target: 'node26',
		external: ['electron'],
		alias: { 'node:crypto': resolve(sourceRoot, 'project-library-sandbox-crypto.ts') },
	});
	for (const name of Object.keys(preloads)) {
		const source = await readFile(join(outputRoot, `${name}.cjs`), 'utf8');
		const required = Array.from(source.matchAll(/require\(["']([^"']+)["']\)/gu), (match) => match[1]);
		if (required.length !== 1 || required[0] !== 'electron') {
			throw new Error(`${name} retained unsupported modules (${required.join(', ')}).`);
		}
	}
}

export async function stageTracktionDesktopPeer({ repositoryRoot, runtimeRoot, target }) {
	const host = resolveNativeAddonPayloadTarget();
	if (host.id !== target) throw new Error(`Tracktion desktop ${target} requires a native ${target} build runner.`);
	try {
		const result = await promisify(execFile)(process.execPath, ['scripts/test-tracktion-session.mjs', '--build-peer'], {
			cwd: repositoryRoot,
		});
		process.stdout.write(result.stdout);
	} catch (error) {
		throw new Error('Could not build the Soundscaper native Tracktion peer. ' + (error.stderr || error.message), { cause: error });
	}
	const windows = target.startsWith('win-');
	const name = windows ? 'soundscaper_tracktion_peer.exe' : 'soundscaper_tracktion_peer';
	const output = join(runtimeRoot, 'tracktion');
	await mkdir(output, { recursive: true });
	await copyFile(join(repositoryRoot, '.native-build/tracktion-session', windows ? 'Release' : '', name), join(output, name));
}
