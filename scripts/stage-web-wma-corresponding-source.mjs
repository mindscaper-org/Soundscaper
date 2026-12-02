/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
	createDesktopBundledCodecCorrespondingSourceZip, fetchVerifiedDesktopBundledCodecSource,
	validateDesktopBundledCodecSourceCheckout,
} from './lib/desktop-bundled-codec-corresponding-source.mjs';
import { readBundledCodecSourceInput } from './lib/bundled-codec-source-input.mjs';

const root = new URL('../', import.meta.url);
const source = await validateDesktopBundledCodecSourceCheckout({ repositoryRoot: import.meta.dirname + '/..' });
const codec = source.codecs.find(({ id }) => id === 'wma');
const descriptors = source.archives.filter(({ codecs }) => codecs.includes('wma'));
const upstream = await Promise.all(descriptors.map(async descriptor => {
	const bytes = await readBundledCodecSourceInput({ fileName: descriptor.fileName, maximumBytes: descriptor.byteLength,
		readRemote: () => fetchVerifiedDesktopBundledCodecSource(descriptor) });
	if (bytes.byteLength !== descriptor.byteLength || createHash('sha256').update(bytes).digest('hex') !== descriptor.sha256) {
		throw new Error(`The WMA source input does not match its pin: ${descriptor.fileName}`);
	}
	return { path: `upstream/${descriptor.fileName}`, bytes };
}));
const local = source.files.filter(({ path }) => path.startsWith('src/common/editor/wma/') || path.startsWith('LICENSES/')
	|| path === 'scripts/build-wma-wasm.mjs' || path === 'scripts/lib/bundled-codec-source-input.mjs');
const instructions = Buffer.from('# Soundscaper WMA corresponding source\n\n'
	+ 'Install Node.js 26.5.0, Docker, GnuPG and tar. From the extracted archive root, run:\n\n'
	+ '```sh\nSOUNDSCAPER_CODEC_SOURCE_DIRECTORY="$PWD/upstream" node scripts/build-wma-wasm.mjs --output wma.wasm\n```\n\n'
	+ 'To use a modified build, update the local source and WASM digests in the manifest, rebuild the module, and replace\n'
	+ '`src/common/editor/wma/wma.wasm` in the matching Soundscaper checkout. Regenerate the\n'
	+ 'payload evidence used by the loader and build and serve the app from the modified checkout.\n\n'
	+ 'The signed FFmpeg source and applicable licenses are in this archive. See the included WMA notice.\n');
const { version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const archive = createDesktopBundledCodecCorrespondingSourceZip({
	applicationVersion: version, codecs: [codec], files: [...local, ...upstream, { path: 'README.md', bytes: instructions }],
});
const output = new URL('./dist/source/wma/', root);
await mkdir(output, { recursive: true });
await writeFile(new URL(`${codec.wasm.sha256}.zip`, output), archive.bytes);
process.stdout.write(`Staged WMA corresponding source in ${join('dist/source/wma', `${codec.wasm.sha256}.zip`)}.\n`);
