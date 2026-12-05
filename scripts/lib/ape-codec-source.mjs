/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readBundledCodecSourceInput } from './bundled-codec-source-input.mjs';

export const APE_SOURCE_PATH = 'src/common/editor/ape';
export const APE_WASM_NAME = 'ape-encoder.wasm';
const MANIFEST = 'source-manifest.json';

export async function readApeCodecSource(repositoryRoot) {
	const manifestBytes = await regularFile(join(repositoryRoot, APE_SOURCE_PATH, MANIFEST));
	const manifest = JSON.parse(manifestBytes);
	if (manifest.schemaVersion !== 1 || manifest.wasm.path !== APE_WASM_NAME) throw new Error('Invalid APE encoder source manifest.');
	const files = await Promise.all(manifest.files.map(async ({ path, sha256 }) => {
		const bytes = await regularFile(join(repositoryRoot, path));
		if (digest(bytes) !== sha256) throw new Error(`The APE encoder source pin changed for ${path}.`);
		return { path, bytes };
	}));
	return { manifest, manifestBytes, files };
}

export async function readApeCodecUpstream({ sdk }) {
	const bytes = await readBundledCodecSourceInput({
		fileName: sdk.fileName,
		maximumBytes: sdk.byteLength,
		async readRemote() {
			const response = await fetch(sdk.url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
			if (!response.ok || !response.body) throw new Error('Could not download the Monkey’s Audio SDK.');
			const archive = new Uint8Array(sdk.byteLength);
			let offset = 0;
			for await (const chunk of response.body) {
				if (chunk.length > archive.length - offset) throw new Error('The Monkey’s Audio SDK exceeds its pinned length.');
				archive.set(chunk, offset);
				offset += chunk.length;
			}
			return archive.subarray(0, offset);
		},
	});
	if (bytes.length !== sdk.byteLength || digest(bytes) !== sdk.sha256) throw new Error('The Monkey’s Audio SDK differs from its pinned archive.');
	return bytes;
}

export async function readApePayload(path, manifest) {
	const bytes = await regularFile(path);
	if (bytes.length !== manifest.wasm.byteLength || digest(bytes) !== manifest.wasm.sha256) {
		throw new Error('The APE encoder does not match the reviewed WASM bytes.');
	}
	return bytes;
}

export async function stageApeCodecNotices({ repositoryRoot, rendererRoot }) {
	const { manifest, manifestBytes, files } = await readApeCodecSource(repositoryRoot);
	const assets = join(rendererRoot, 'assets');
	const candidates = (await readdir(assets)).filter(name => /^ape-encoder-[\w-]+\.wasm$/u.test(name));
	if (candidates.length !== 1) throw new Error('The renderer must contain one APE encoder payload.');
	await readApePayload(join(assets, candidates[0]), manifest);
	const directory = join(rendererRoot, 'source', 'ape', manifest.wasm.sha256);
	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, MANIFEST), manifestBytes);
	for (const { path, bytes } of files.filter(file => manifest.notices.includes(file.path))) {
		await writeFile(join(directory, path.split('/').at(-1)), bytes);
	}
	return directory;
}

export function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

async function regularFile(path) {
	const stat = await lstat(path);
	if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`APE codec input must be a regular file: ${path}`);
	return readFile(path);
}
