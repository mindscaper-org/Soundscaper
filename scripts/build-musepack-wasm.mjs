/* SPDX-License-Identifier: AGPL-3.0-only */

import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { MUSEPACK_SOURCE_PATH, readMusepackArchive, readMusepackSource, verifyMusepackBytes } from './lib/musepack-source.mjs';

const root = resolve(import.meta.dirname, '..');
const [flag, file, ...extra] = process.argv.slice(2);
if (flag !== undefined && (flag !== '--output' || !file || extra.length)) throw new TypeError('Expected --output followed by the WASM destination.');
const destination = file ? resolve(file) : join(root, MUSEPACK_SOURCE_PATH, 'musepack.wasm');
const { manifest } = await readMusepackSource(root);
const source = await readMusepackArchive(manifest.archive);
const scratch = await mkdtemp(join(tmpdir(), 'scape-musepack-'));
try {
	const archive = join(scratch, manifest.archive.name);
	await writeFile(archive, source, { flag: 'wx' });
	run('tar', ['-xzf', archive, '-C', scratch]);
	const build = join(scratch, `musepack_src_r${manifest.revision}`);
	for (const file of ['musepack_encode.c', 'musepack_decode.c', 'sequential-wasm.patch']) {
		await copyFile(join(root, MUSEPACK_SOURCE_PATH, 'native', file), join(build, file));
	}
	run('patch', ['-d', build, '-p1', '-i', join(build, 'sequential-wasm.patch')]);
	run('docker', ['run', '--rm', '--platform=linux/amd64', '--network', 'none', '--memory', '3g', '--cpus', '4',
		'--user', `${process.getuid()}:${process.getgid()}`, '-v', `${build}:/build`, '-w', '/build',
		'-e', 'TZ=UTC', '-e', 'LC_ALL=C', '-e', `SOURCE_DATE_EPOCH=${manifest.toolchain.sourceDateEpoch}`, manifest.toolchain.image,
		'bash', '-ec', `emcc -O2 -flto -std=gnu99 -Wno-implicit-function-declaration -Iinclude -Impcenc -Ilibmpcenc -Ilibmpcpsy
			musepack_encode.c musepack_decode.c common/crc32.c common/fastmath.c
			libmpcenc/*.c libmpcpsy/*.c libmpcdec/*.c
			--no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sSTACK_SIZE=524288 -sINITIAL_MEMORY=4194304 -sMALLOC=emmalloc
			-Wl,--strip-all -o musepack.wasm`.replaceAll(/\n\s*/gu, ' ')]);
	const built = join(build, 'musepack.wasm');
	verifyMusepackBytes(await readFile(built), manifest.wasm, 'Rebuilt Musepack payload');
	await copyFile(built, destination);
} finally { await rm(scratch, { recursive: true, force: true }); }

function run(command, args) {
	const child = spawnSync(command, args, { stdio: 'inherit' });
	if (child.error) throw child.error;
	if (child.status !== 0) throw new Error(`${command} exited with status ${child.status}.`);
}
