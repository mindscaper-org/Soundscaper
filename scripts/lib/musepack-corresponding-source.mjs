/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { readMusepackArchive, readMusepackSource, verifyMusepackBytes } from './musepack-source.mjs';

const instructions = `# Musepack corresponding source

Install Node.js 26.5.0, Docker, tar, and patch. From the extracted archive root, run:

\`\`\`sh
SOUNDSCAPER_CODEC_SOURCE_DIRECTORY="$PWD/upstream" node scripts/build-musepack-wasm.mjs --output musepack.wasm
\`\`\`

To use modified inputs, update their hashes in the source manifest. The build
reports the resulting payload length and SHA-256 if the existing pin differs.
Update the manifest and the runtime evidence file with those values and rerun
the build. Replace the WASM and local source in the matching application source
checkout and rebuild that application to use the replacement codec.
`;

export async function stageMusepackCorrespondingSource({ repositoryRoot, rendererRoot }) {
	const { manifest, files } = await readMusepackSource(repositoryRoot);
	const assets = join(rendererRoot, 'assets');
	const candidates = (await readdir(assets)).filter(name => /^musepack-[\w-]+\.wasm$/u.test(name));
	if (candidates.length !== 1) throw new Error('The renderer must contain one Musepack WASM payload.');
	verifyMusepackBytes(await readFile(join(assets, candidates[0])), manifest.wasm, 'Staged Musepack payload');
	const archive = await readMusepackArchive(manifest.archive);
	const paths = [['README.md', strToU8(instructions)], [`upstream/${manifest.archive.name}`, archive],
		...files.map(({ path, bytes }) => [path, bytes])].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
	const directory = join(rendererRoot, 'source', 'musepack');
	const output = join(directory, `${manifest.wasm.sha256}.zip`);
	await mkdir(directory, { recursive: true });
	await writeFile(output, zipSync(Object.fromEntries(paths), { level: 0, mtime: new Date(2026, 11, 3) }), { flag: 'wx' });
	return output;
}
