/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { readSndfileSourceArchive, SNDFILE_ARCHIVE_NAME, SNDFILE_VERSION } from './sndfile-source.mjs';

const component = 'src/common/editor/sndfile';
const wasmName = 'sndfile-codec.wasm';
const loaderName = 'sndfile-codec.mjs';
const frontend = 'native/sndfile-tool';

export async function auditSndfileWasm(repositoryRoot) {
	const manifestBytes = await readFile(join(repositoryRoot, component, 'source-manifest.json'));
	const manifest = JSON.parse(manifestBytes);
	if (manifest.libsndfile !== SNDFILE_VERSION) throw new Error('The libsndfile WASM build version changed.');
	for (const name of [wasmName, loaderName]) {
		const bytes = await readFile(join(repositoryRoot, component, 'native', name));
		verifyArtifact(bytes, manifest.files[name], name);
	}
	return { manifest, manifestBytes };
}

export async function stageSndfileWasmCorrespondingSource({ repositoryRoot, rendererRoot, sourceArchiveRoot }) {
	const { manifest, manifestBytes } = await auditSndfileWasm(repositoryRoot);
	const assets = join(rendererRoot, 'assets');
	const payloads = (await readdir(assets)).filter(name => /^sndfile-codec-[\w-]+\.wasm$/u.test(name));
	if (payloads.length !== 1) throw new Error('The Pages application must contain one libsndfile WASM payload.');
	const pin = manifest.files[wasmName];
	verifyArtifact(await readFile(join(assets, payloads[0])), pin, payloads[0]);
	const instructions = `# libsndfile WASM corresponding source

Use Docker, tar and Git on a Unix host. Run these commands from the extracted archive root.

\`\`\`sh
mkdir build
tar -xzf ${SNDFILE_ARCHIVE_NAME} -C build
patch="$PWD/${frontend}/wavlike-cue-label.patch"
(cd build/libsndfile-${SNDFILE_VERSION} && git apply --unidiff-zero "$patch")
docker run --rm --network=none --user "$(id -u):$(id -g)" \\
  --volume "$PWD:/work:ro" --volume "$PWD/build:/build" --workdir /build \\
  --env EM_CACHE=/build/cache --env SOURCE_DATE_EPOCH=1691884800 \\
  ${manifest.dockerImage} sh /work/${frontend}/build-wasm.sh ${SNDFILE_VERSION}
\`\`\`

The WebAssembly and loader are written to build/. To use a modified build,
replace ${component}/native/${wasmName} and ${component}/native/${loaderName} in
an application source checkout. Update their byte lengths and digests in
${component}/source-manifest.json and rebuild the application.
`;
	const files = await Promise.all(['codec.c', 'codec.h', 'wasm.c', 'wavlike-cue-label.patch', 'build-wasm.sh']
		.map(async name => [`${frontend}/${name}`, await readFile(join(repositoryRoot, frontend, name))]));
	const archive = zipSync(Object.fromEntries([
		['README.md', strToU8(instructions)], ['source-manifest.json', manifestBytes],
		['NOTICE.md', await readFile(join(repositoryRoot, component, 'NOTICE.md'))],
		['COPYING', await readFile(join(repositoryRoot, component, 'COPYING'))],
		['LICENSE', await readFile(join(repositoryRoot, 'LICENSE'))],
		[SNDFILE_ARCHIVE_NAME, await readSndfileSourceArchive(sourceArchiveRoot)], ...files,
	]), { level: 0, mtime: new Date(2026, 11, 3) });
	const destination = join(rendererRoot, 'source', 'sndfile');
	await mkdir(destination, { recursive: true });
	const path = join(destination, `${pin.sha256}.zip`);
	await writeFile(path, archive, { flag: 'wx' });
	return path;
}

function verifyArtifact(bytes, pin, name) {
	if (bytes.byteLength !== pin.byteLength || createHash('sha256').update(bytes).digest('hex') !== pin.sha256) {
		throw new Error(`The libsndfile WASM artifact ${name} does not match the reviewed manifest.`);
	}
}
