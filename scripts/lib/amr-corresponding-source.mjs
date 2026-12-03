/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createDesktopBundledCodecCorrespondingSourceZip, fetchVerifiedDesktopBundledCodecSource } from './desktop-bundled-codec-corresponding-source.mjs';
import { readBundledCodecSourceInput } from './bundled-codec-source-input.mjs';

const instructions = Buffer.from('# Soundscaper AMR corresponding source\n\n'
	+ 'Install Node.js 26.5.0, Docker and tar. From the extracted archive root, run:\n\n'
	+ '```sh\nSOUNDSCAPER_CODEC_SOURCE_DIRECTORY="$PWD/upstream" node scripts/build-amr-wasm.mjs --output amr.wasm\n```\n\n'
	+ 'The upstream archives and applicable licenses are in this archive. See the included AMR notice.\n');

export async function stageAmrCorrespondingSource({ repositoryRoot, rendererRoot, source, applicationVersion }) {
	const codec = source.codecs.find(({ id }) => id === 'amr');
	if (codec === undefined) throw new Error('The AMR corresponding-source inventory is missing.');
	const assets = join(rendererRoot, 'assets');
	const payloads = (await readdir(assets)).filter(name => /^amr-[\w-]+\.wasm$/u.test(name));
	if (payloads.length !== 1) throw new Error('The renderer must contain one built-in AMR payload.');
	verify(await readFile(join(assets, payloads[0])), codec.wasm.byteLength, codec.wasm.sha256, payloads[0]);
	const upstream = await Promise.all(source.archives.filter(({ codecs }) => codecs.includes('amr')).map(async descriptor => {
		const { fileName, byteLength, sha256 } = descriptor;
		const bytes = await readBundledCodecSourceInput({ fileName, maximumBytes: byteLength,
			readRemote: () => fetchVerifiedDesktopBundledCodecSource(descriptor) });
		verify(bytes, byteLength, sha256, fileName);
		return { path: `upstream/${fileName}`, bytes };
	}));
	const local = source.files.filter(({ path }) => path.startsWith('src/common/editor/amr/') || path.startsWith('LICENSES/')
		|| ['scripts/build-amr-wasm.mjs', 'scripts/build-amr-wasm.sh', 'scripts/lib/bundled-codec-source-input.mjs'].includes(path));
	const rendererCode = ['src/common/editor/amr/amr-codec.ts', 'src/common/editor/amr/amr-browser-encode.ts'];
	const app = await Promise.all(rendererCode.map(async path => ({ path, bytes: await readFile(join(repositoryRoot, path)) })));
	const archive = createDesktopBundledCodecCorrespondingSourceZip({
		applicationVersion, codecs: [codec], files: [...local, ...app, ...upstream, { path: 'README.md', bytes: instructions }],
	});
	const directory = join(rendererRoot, 'source', 'amr');
	const output = join(directory, `${codec.wasm.sha256}.zip`);
	await mkdir(directory, { recursive: true });
	await writeFile(output, archive.bytes, { flag: 'wx' });
	return output;
}

function verify(bytes, byteLength, sha256, path) {
	if (bytes.byteLength !== byteLength || createHash('sha256').update(bytes).digest('hex') !== sha256) {
		throw new Error(`The AMR source or payload does not match its pin: ${path}`);
	}
}
