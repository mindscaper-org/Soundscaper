/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { prepareSndfileSource, SNDFILE_ARCHIVE_NAME, SNDFILE_CUE_PATCH } from './sndfile-source.mjs';
import { createDesktopSd2Files } from '../../desktop/desktop-sd2-files.ts';
import { SNDFILE_MANIFEST, SNDFILE_RUNTIME_DIR, SNDFILE_TOOL_PROTOCOL, SNDFILE_VERSION, readSndfileIdentity,
	verifySndfileExecutable } from '../../desktop/sndfile-runtime.ts';

const run = promisify(execFile);
export const SNDFILE_CORRESPONDING_SOURCE_FILES = Object.freeze([SNDFILE_ARCHIVE_NAME, 'CMakeLists.txt', SNDFILE_CUE_PATCH, 'codec.c', 'codec.h', 'main.c', 'sd2.c', 'sd2.h', 'COPYING', 'NOTICE']);
const describe = (bytes) => ({ byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') });

export async function buildDesktopSndfile({ repositoryRoot, target, scratch, sourceArchiveRoot, payload }) {
	const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform];
	if (target !== `${platform}-${process.arch}` || !['linux-x64', 'linux-arm64', 'mac-arm64', 'win-x64', 'win-arm64'].includes(target)) {
		throw new Error('The libsndfile build requires a matching supported native target.');
	}
	const prefix = join(scratch, 'prefix');
	const librarySource = await prepareSndfileSource({ repositoryRoot, directory: scratch, sourceArchiveRoot });
	const frontend = join(repositoryRoot, 'native/sndfile-tool');
	const generator = platform === 'win' ? [
		'-A', process.arch === 'arm64' ? 'ARM64' : 'x64',
		'-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded',
	]
		: platform === 'mac' ? ['-DCMAKE_OSX_ARCHITECTURES=arm64', '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0'] : [];
	const build = async (label, source, flags, install) => {
		const path = join(scratch, `build-${label}`);
		await run('cmake', ['-S', source, '-B', path, ...generator,
			'-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_POLICY_VERSION_MINIMUM=3.10',
			`-DCMAKE_PREFIX_PATH=${prefix}`, `-DCMAKE_INSTALL_PREFIX=${install}`,
			'-DBUILD_SHARED_LIBS=OFF', '-DBUILD_TESTING=OFF', '-DCMAKE_INSTALL_LIBDIR=lib', ...flags]);
		await run('cmake', ['--build', path, '--config', 'Release', '--parallel', '2'], { maxBuffer: 8 * 1024 * 1024 });
		await run('cmake', ['--install', path, '--config', 'Release', '--prefix', install], { maxBuffer: 4 * 1024 * 1024 });
	};
	await build('sndfile', librarySource, [
		'-DBUILD_PROGRAMS=OFF', '-DBUILD_EXAMPLES=OFF', '-DENABLE_EXTERNAL_LIBS=OFF', '-DENABLE_MPEG=OFF', '-DENABLE_CPACK=OFF',
	], prefix);
	await build('tool', frontend, [], payload);
	const executableName = platform === 'win' ? 'sndfile-tool.exe' : 'sndfile-tool';
	const executable = join(payload, executableName);
	if (platform === 'mac') await run('codesign', ['--force', '--sign', '-', executable]);
	await smokeSndfile(executable, scratch);
	return { executableName, executable, frontend, librarySource };
}

async function smokeSndfile(executable, scratch) {
	const { stdout } = await run(executable, ['version'], { cwd: scratch, timeout: 5000 });
	if (stdout.trim() !== `soundscaper-sndfile-tool ${SNDFILE_TOOL_PROTOCOL} libsndfile-${SNDFILE_VERSION}`) {
		throw new Error('The native libsndfile version canary failed.');
	}
	await writeFile(join(scratch, 'input.pcm'), Buffer.alloc(512));
	for (const [argumentsForTool, signature] of [
		[['vox', '6000', '512', '2092'], 'RIFF'],
		[['encode', '1', '48000', '2', '16', '64', '300'], 'RIFF'],
		[['encode', '2', '48000', '2', '24', '64', '438'], 'FORM'],
	]) {
		await run(executable, argumentsForTool, { cwd: scratch, timeout: 5000 });
		const output = await readFile(join(scratch, 'output.audio'));
		if (output.toString('ascii', 0, 4) !== signature) throw new Error('The native libsndfile codec canary failed.');
		await rm(join(scratch, 'output.audio'));
		if (signature === 'RIFF' && argumentsForTool[0] === 'encode') {
			await writeFile(join(scratch, 'input.pcm'), output);
			await run(executable, ['decode', String(output.byteLength), '532'], { cwd: scratch, timeout: 5000 });
			const pcm = await readFile(join(scratch, 'output.audio'));
			if (pcm.toString('ascii', 0, 4) !== 'SCPM' || pcm.byteLength !== 532) throw new Error('The native PCM import canary failed.');
			await rm(join(scratch, 'output.audio'));
			await writeFile(join(scratch, 'input.pcm'), Buffer.alloc(512));
		}
	}
	await run(executable, ['encode', '1', '48000', '2', '16', '64', '300'], { cwd: scratch, timeout: 5000 });
	const staged = join(scratch, 'output.audio');
	const sd2 = join(scratch, 'canary.sd2');
	const files = createDesktopSd2Files({ scratchRoot: scratch, getExecutable: async () => executable });
	await files.publish(staged, sd2, () => undefined);
	const imported = await files.import(sd2, () => undefined);
	try {
		const wave = await readFile(imported.path);
		if (wave.toString('ascii', 0, 4) !== 'RIFF' || wave.readUInt16LE(22) !== 2
			|| wave.readUInt32LE(24) !== 48_000 || wave.readUInt16LE(34) !== 16
			|| !(await readFile(sd2)).equals(Buffer.alloc(256))) throw new Error('The native SD2 codec canary failed.');
	} finally { await imported.dispose(); }
}

export async function stageDesktopSndfile({ repositoryRoot, runtimeRoot, desktopRoot, licenseRoot, target, sourceArchiveRoot }) {
	const temporary = await mkdtemp(join(tmpdir(), 'desktop-sndfile-'));
	try {
		const { executableName, executable, frontend, librarySource } = await buildDesktopSndfile({
			repositoryRoot, target, sourceArchiveRoot, scratch: temporary, payload: join(runtimeRoot, SNDFILE_RUNTIME_DIR),
		});
		const binary = describe(await readFile(executable));
		const manifest = Buffer.from(`${JSON.stringify({ version: SNDFILE_VERSION, protocol: SNDFILE_TOOL_PROTOCOL, target, ...binary })}\n`);
		await writeFile(join(desktopRoot, SNDFILE_MANIFEST), manifest, { flag: 'wx' });
		const licenses = join(licenseRoot, SNDFILE_RUNTIME_DIR);
		await mkdir(licenses, { recursive: true });
		const descriptors = {};
		for (const name of SNDFILE_CORRESPONDING_SOURCE_FILES) {
			const directory = name === SNDFILE_ARCHIVE_NAME ? temporary
				: name === 'COPYING' ? librarySource : frontend;
			const path = join(licenses, name);
			await copyFile(join(directory, name), path);
			descriptors[name] = describe(await readFile(path));
		}
		return { executableName, target, binary, manifest: describe(manifest), sources: descriptors };
	} finally {
		await rm(temporary, { recursive: true, force: true });
	}
}

export async function assertStagedSndfile({ receipt, runtimeRoot, licenseRoot, manifestBytes }) {
	const payload = join(runtimeRoot, SNDFILE_RUNTIME_DIR);
	const payloadNames = await readdir(payload).catch(error => {
		if (error.code === 'ENOENT') return [];
		throw error;
	});
	if (!receipt) {
		if (payloadNames.length) throw new Error('The desktop package contains an unmanaged libsndfile executable.');
		return;
	}
	const manifest = describe(manifestBytes);
	if (manifest.sha256 !== receipt.manifest.sha256 || manifest.byteLength !== receipt.manifest.byteLength) {
		throw new Error('The packaged libsndfile manifest changed.');
	}
	const identity = readSndfileIdentity(manifestBytes, runtimeRoot, receipt.target);
	await verifySndfileExecutable(identity);
	if (payloadNames.join() !== receipt.executableName || identity.sha256 !== receipt.binary.sha256
		|| identity.byteLength !== receipt.binary.byteLength) throw new Error('The packaged libsndfile payload changed.');
	const licenses = join(licenseRoot, SNDFILE_RUNTIME_DIR);
	if ((await readdir(licenses)).sort().join() !== [...SNDFILE_CORRESPONDING_SOURCE_FILES].sort().join()) {
		throw new Error('The packaged libsndfile source set changed.');
	}
	for (const name of SNDFILE_CORRESPONDING_SOURCE_FILES) {
		const actual = describe(await readFile(join(licenses, name)));
		const expected = receipt.sources[name];
		if (actual.sha256 !== expected.sha256 || actual.byteLength !== expected.byteLength) {
			throw new Error('The packaged libsndfile corresponding source changed.');
		}
	}
}
