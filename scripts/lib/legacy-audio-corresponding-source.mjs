/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { LEGACY_AUDIO_SOURCE_PATH, readLegacyAudioPayload, readLegacyAudioSource, readLegacyAudioUpstream } from './legacy-audio-source.mjs';

const instructions = `# Built-in legacy audio corresponding source

Install Node.js 26.5.0, Docker, GnuPG and tar on a Unix host. Run this command
from the extracted archive root.

\`\`\`sh
SOUNDSCAPER_CODEC_SOURCE_DIRECTORY="$PWD/upstream" node scripts/build-legacy-audio-wasm.mjs --output legacy-audio.wasm
\`\`\`

To use a modified build, update the local source hashes in the manifest and
run the build. Record the rebuilt byte length and SHA-256 printed by the
recipe in the manifest and payload evidence, then rerun the build. Replace
the payload and evidence in the matching application source checkout and
build the application. The license and notice identify the sources.
`;

export async function stageLegacyAudioCorrespondingSource({ repositoryRoot, rendererRoot }) {
	const { manifest, manifestBytes, localFiles } = await readLegacyAudioSource(repositoryRoot);
	const assets = join(rendererRoot, 'assets');
	const candidates = (await readdir(assets)).filter(name => /^legacy-audio-[\w-]+\.wasm$/u.test(name));
	if (candidates.length !== 1) throw new Error('The renderer must contain one built-in audio payload.');
	await readLegacyAudioPayload(join(assets, candidates[0]), manifest);
	const upstream = await readLegacyAudioUpstream(manifest);
	const files = Object.fromEntries([
		['README.md', strToU8(instructions)],
		[`${LEGACY_AUDIO_SOURCE_PATH}/source-manifest.json`, manifestBytes],
		...upstream.map(({ path, bytes }) => [`upstream/${path}`, bytes]),
		...localFiles.map(({ path, bytes }) => [path, bytes]),
	].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
	const directory = join(rendererRoot, 'source', 'legacy-audio');
	const output = join(directory, `${manifest.wasm.sha256}.zip`);
	const archive = zipSync(files, { level: 0, mtime: new Date(2026, 11, 3) });
	await mkdir(directory, { recursive: true });
	await writeFile(output, archive, { flag: 'wx' });
	return output;
}
