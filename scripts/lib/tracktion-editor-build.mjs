/* SPDX-License-Identifier: AGPL-3.0-only */

import { resolve } from 'node:path';

import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '../..');

export async function buildTracktionAudioWorklet(destination) {
	await build({
		entryPoints: [resolve(root, 'src/soundscaper/tracktion-audio-worklet.ts')],
		outfile: resolve(destination, 'tracktion-audio-worklet.js'),
		platform: 'browser', format: 'iife', bundle: true, minify: true,
	});
}

export async function buildTracktionProjectWorker(destination) {
	await Promise.all([build({
		entryPoints: [resolve(root, 'native/soundscaper-tracktion/wasm/tracktion-project-worker.ts')],
		outfile: resolve(destination, 'tracktion-project-worker.js'),
		platform: 'browser',
		format: 'iife',
		bundle: true,
	}), build({
		entryPoints: [resolve(root, 'src/soundscaper/tracktion-legacy-archive.ts')],
		outdir: destination,
		platform: 'browser', format: 'esm', bundle: true, minify: true, splitting: true,
		chunkNames: 'tracktion-legacy-[name]-[hash]',
	})]);
}
