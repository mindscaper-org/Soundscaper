/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
	createDesktopBundledCodecCorrespondingSourceZip, fetchVerifiedDesktopBundledCodecSource,
	validateDesktopBundledCodecSourceCheckout,
} from './lib/desktop-bundled-codec-corresponding-source.mjs';
import { readBundledCodecSourceInput } from './lib/bundled-codec-source-input.mjs';
import { stageAmrCorrespondingSource } from './lib/amr-corresponding-source.mjs';
import { stageApeCodecNotices } from './lib/ape-codec-source.mjs';
import { webBuildProductId } from './lib/product-web-routing.mjs';
import { stageMusepackCorrespondingSource } from './lib/musepack-corresponding-source.mjs';
import { stageLegacyAudioCorrespondingSource } from './lib/legacy-audio-corresponding-source.mjs';
import { stageSndfileWasmCorrespondingSource } from './lib/sndfile-wasm-corresponding-source.mjs';
import { stageWmvCorrespondingSource } from './lib/wmv-corresponding-source.mjs';

const root = new URL('../', import.meta.url);
const repositoryRoot = resolve(import.meta.dirname, '..');
const rendererRoot = resolve(repositoryRoot, process.argv[2] ?? 'dist');
const productId = webBuildProductId();
await stageWebCodecSources();

async function stageWebCodecSources() {
	if (productId === 'lightscaper' || productId === 'motionscaper') {
		// The timeline editors own the payloads handled by this staging step.
		const assets = await readdir(join(rendererRoot, 'assets'));
		const payload = assets.find(name => /^(?:wma|legacy-audio|musepack|ape-encoder|amr|sndfile-codec|wmv)(?:-[\w-]+)?\.wasm$/u.test(name));
		if (payload) throw new Error(`${payload} requires its corresponding-source staging on ${productId}.`);
		return;
	}
	const source = await validateDesktopBundledCodecSourceCheckout({ repositoryRoot });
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
	const output = join(rendererRoot, 'source', 'wma');
	await mkdir(output, { recursive: true });
	const wmaOutput = join(output, `${codec.wasm.sha256}.zip`);
	await writeFile(wmaOutput, archive.bytes);
	process.stdout.write(`Staged WMA corresponding source in ${wmaOutput}.\n`);
	const audioOutput = await stageLegacyAudioCorrespondingSource({ repositoryRoot, rendererRoot });
	process.stdout.write(`Staged built-in audio corresponding source in ${audioOutput}.\n`);
	const musepackOutput = await stageMusepackCorrespondingSource({ repositoryRoot, rendererRoot });
	process.stdout.write(`Staged Musepack corresponding source in ${musepackOutput}.\n`);
	const apeNotices = await stageApeCodecNotices({ repositoryRoot, rendererRoot });
	process.stdout.write(`Staged Monkey’s Audio encoder notices in ${apeNotices}.\n`);
	const amrOutput = await stageAmrCorrespondingSource({ repositoryRoot, rendererRoot, source, applicationVersion: version });
	process.stdout.write(`Staged AMR corresponding source in ${amrOutput}.\n`);
	const sndfileOutput = await stageSndfileWasmCorrespondingSource({ repositoryRoot, rendererRoot });
	process.stdout.write(`Staged libsndfile WASM corresponding source in ${sndfileOutput}.\n`);
	if (productId === 'soundscaper') {
		const name = 'libltc-1.3.2-source.zip';
		const sourcePath = `LICENSES/libltc/${name}`;
		const contents = await readFile(join(repositoryRoot, sourcePath));
		const manifest = JSON.parse(await readFile(join(repositoryRoot, 'src/common/editor/ltc/native/source-manifest.json'), 'utf8'));
		if (createHash('sha256').update(contents).digest('hex') !== manifest.localFiles[sourcePath]) {
			throw new Error('The libltc corresponding source archive failed authentication.');
		}
		const destination = join(rendererRoot, 'source', 'ltc');
		await mkdir(destination, { recursive: true });
		await writeFile(join(destination, name), contents);
	}
	if (productId === 'framescaper') {
		const wmvOutput = await stageWmvCorrespondingSource({ repositoryRoot, rendererRoot });
		process.stdout.write(`Staged WMV corresponding source in ${wmvOutput}.\n`);
	}
}
