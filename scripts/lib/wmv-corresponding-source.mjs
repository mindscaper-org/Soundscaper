/* SPDX-License-Identifier: AGPL-3.0-only */

import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { downloadCiBytes } from './ci-download-retry.mjs';
import { readWmvPayload, readWmvSourceManifest, readWmvUpstream, sha256, WMV_SOURCE_PATH } from './wmv-source.mjs';


const README = `# Framescaper legacy video corresponding source

The module contains a restricted selection of encoders, decoders, containers
and filters from the signed FFmpeg release, the libvpx VP9 encoder and the
Framescaper wrapper. The source manifest records the closure. See the included
NOTICE and licenses.

Install Node.js 26.5.0, Docker, GnuPG, patch and tar on a Unix host. From this
archive's extracted root, run:

\`\`\`sh
SOUNDSCAPER_CODEC_SOURCE_DIRECTORY="$PWD/upstream" node scripts/build-wmv-wasm.mjs --output wmv.wasm
\`\`\`

To use a modified build, update the local source hashes in the manifest, run
the build, and record the rebuilt byte length and SHA-256 printed by the
recipe. Update the manifest and payload evidence with those values and rerun
the build. Replace wmv.wasm and its evidence in the matching Framescaper
application source checkout, then build that application.
`;

export async function stageWmvCorrespondingSource({ repositoryRoot, rendererRoot }) {
	const { manifest, manifestBytes, local, buildFiles } = await readWmvSourceManifest(repositoryRoot);
	await readWmvPayload(repositoryRoot, manifest);
	const assets = join(rendererRoot, 'assets');
	const candidates = (await readdir(assets)).filter(name => /^wmv-.+\.wasm$/u.test(name));
	const payload = candidates.length === 1 ? join(assets, candidates[0]) : null;
	if (!payload) throw new Error('The Framescaper renderer must contain one WMV payload.');
	const metadata = await lstat(payload);
	if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size !== manifest.wasm.byteLength
		|| sha256(await readFile(payload)) !== manifest.wasm.sha256) {
		throw new Error('The Framescaper renderer WMV payload differs from the admitted artifact.');
	}
	const upstream = await readWmvUpstream(manifest, (url, maximumBytes) =>
		downloadCiBytes(url, { maximumBytes, timeoutMs: 120_000, redirect: 'error' }));
	const files = Object.fromEntries([
		['README.md', strToU8(README)],
		[`${WMV_SOURCE_PATH}/source-manifest.json`, manifestBytes],
		...local.map(({ path, bytes }) => [`${WMV_SOURCE_PATH}/${path}`, bytes]),
		...upstream.map(({ path, bytes }) => [`upstream/${path}`, bytes]),
		...buildFiles.map(({ path, bytes }) => [path, bytes]),
	].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
	const directory = join(rendererRoot, 'source', 'wmv');
	const output = join(directory, `${manifest.wasm.sha256}.zip`);
	const archive = zipSync(files, { level: 0, mtime: new Date(2026, 11, 2) });
	await mkdir(directory, { recursive: true });
	await writeFile(output, archive, { flag: 'wx' });
	return output;
}
