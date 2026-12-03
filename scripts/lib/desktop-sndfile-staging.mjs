/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fetchVerifiedDesktopBundledCodecSource } from './desktop-bundled-codec-corresponding-source.mjs';
import { SNDFILE_MANIFEST, SNDFILE_RUNTIME_DIR, SNDFILE_VERSION, readSndfileIdentity,
	verifySndfileExecutable } from '../../desktop/sndfile-runtime.ts';

const run = promisify(execFile);
const entries = [
	['ogg', 'libogg-1.3.6.tar.xz', 439952, ['-DINSTALL_DOCS=OFF']],
	['flac', 'flac-1.5.0.tar.xz', 1078872, ['-DBUILD_PROGRAMS=OFF', '-DBUILD_EXAMPLES=OFF', '-DBUILD_DOCS=OFF', '-DBUILD_CXXLIBS=OFF', '-DWITH_OGG=OFF']],
	['vorbis', 'libvorbis-1.3.7.tar.xz', 1203792, []],
	['opus', 'opus-1.6.1.tar.gz', 10472813, ['-DOPUS_BUILD_PROGRAMS=OFF', '-DOPUS_BUILD_TESTING=OFF']],
	['sndfile', `libsndfile-${SNDFILE_VERSION}.tar.gz`, 684875,
		['-DBUILD_PROGRAMS=OFF', '-DBUILD_EXAMPLES=OFF', '-DENABLE_EXTERNAL_LIBS=ON', '-DENABLE_MPEG=OFF', '-DENABLE_CPACK=OFF']],
];
export const SNDFILE_CORRESPONDING_SOURCE_FILES = Object.freeze([...entries.map(([, archive]) => archive), 'CMakeLists.txt', 'flac-verify.patch', 'opus-music.patch', 'codec.c', 'codec.h', 'main.c', 'COPYING', 'NOTICE']);
const describe = (bytes) => ({ byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') });

async function upstream(repositoryRoot, name) {
	if (name === 'sndfile') {
		return {
			archiveUrl: `https://codeload.github.com/libsndfile/libsndfile/tar.gz/refs/tags/${SNDFILE_VERSION}`,
			archiveSha256: 'ffe12ef8add3eaca876f04087734e6e8e029350082f3251f565fa9da55b52121',
		};
	}
	const manifest = name === 'ogg' ? 'vorbis' : name;
	return JSON.parse(await readFile(join(repositoryRoot, 'src/common/editor', manifest, 'source-manifest.json'), 'utf8'))[name];
}

async function obtain(repositoryRoot, entry, directory, sourceArchiveRoot) {
	const [name, fileName, byteLength] = entry;
	const source = await upstream(repositoryRoot, name);
	const bytes = sourceArchiveRoot ? await readFile(join(sourceArchiveRoot, fileName))
		: await fetchVerifiedDesktopBundledCodecSource({
			fileName, byteLength, sha256: source.archiveSha256,
			url: source.archiveUrl, redirectUrl: source.archiveRedirectUrl,
		});
	const actual = describe(bytes);
	if (actual.byteLength !== byteLength || actual.sha256 !== source.archiveSha256) {
		throw new Error(`The libsndfile source archive ${fileName} failed verification.`);
	}
	const archive = join(directory, fileName);
	await writeFile(archive, bytes);
	await run('cmake', ['-E', 'tar', 'xf', archive], { cwd: directory });
	return join(directory, fileName.replace(/\.tar\.(?:gz|xz)$/u, ''));
}

export async function buildDesktopSndfile({ repositoryRoot, target, scratch, sourceArchiveRoot, payload }) {
	const platform = { darwin: 'mac', win32: 'win', linux: 'linux' }[process.platform];
	if (target !== `${platform}-${process.arch}` || !['linux-x64', 'linux-arm64', 'mac-arm64', 'win-x64', 'win-arm64'].includes(target)) {
		throw new Error('The libsndfile build requires a matching supported native target.');
	}
	const prefix = join(scratch, 'prefix');
	const sourceResults = await Promise.allSettled(entries.map(async entry => await obtain(repositoryRoot, entry, scratch, sourceArchiveRoot)));
	const available = sourceResults.map(result => {
		if (result.status === 'rejected') throw result.reason;
		return result.value;
	});
	const frontend = join(repositoryRoot, 'native/sndfile-tool');
	const sndfileSource = join(scratch, 'reviewed-sndfile-source');
	await cp(available.at(-1), sndfileSource, { recursive: true });
	await run('git', ['apply', '--unidiff-zero', join(frontend, 'flac-verify.patch'), join(frontend, 'opus-music.patch')], {
		cwd: sndfileSource, env: { ...process.env, GIT_CEILING_DIRECTORIES: scratch },
	});
	available[available.length - 1] = sndfileSource;
	const generator = platform === 'win' ? [
		'-A', process.arch === 'arm64' ? 'ARM64' : 'x64',
		'-DCMAKE_POLICY_DEFAULT_CMP0091=NEW', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded', '-DOPUS_STATIC_RUNTIME=ON',
	]
		: platform === 'mac' ? ['-DCMAKE_OSX_ARCHITECTURES=arm64', '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0'] : [];
	const environment = { ...process.env, PKG_CONFIG_LIBDIR: join(prefix, 'lib/pkgconfig') };
	const build = async (label, source, flags, install) => {
		const path = join(scratch, `build-${label}`);
		await run('cmake', ['-S', source, '-B', path, ...generator,
			'-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_POLICY_VERSION_MINIMUM=3.10',
			`-DCMAKE_PREFIX_PATH=${prefix}`, `-DCMAKE_INSTALL_PREFIX=${install}`,
			'-DBUILD_SHARED_LIBS=OFF', '-DBUILD_TESTING=OFF', '-DCMAKE_INSTALL_LIBDIR=lib', ...flags], { env: environment });
		await run('cmake', ['--build', path, '--config', 'Release', '--parallel', '2'], { env: environment, maxBuffer: 8 * 1024 * 1024 });
		await run('cmake', ['--install', path, '--config', 'Release', '--prefix', install], { env: environment, maxBuffer: 4 * 1024 * 1024 });
	};
	for (let index = 0; index < entries.length; index += 1) {
		const [name, , , flags] = entries[index];
		await build(name, available[index], flags, prefix);
	}
	await build('tool', frontend, [], payload);
	const executableName = platform === 'win' ? 'sndfile-tool.exe' : 'sndfile-tool';
	const executable = join(payload, executableName);
	if (platform === 'mac') await run('codesign', ['--force', '--sign', '-', executable]);
	await smokeSndfile(executable, scratch);
	return { executableName, executable, frontend, librarySource: available.at(-1) };
}

async function smokeSndfile(executable, scratch) {
	const { stdout } = await run(executable, ['version'], { cwd: scratch, timeout: 5000 });
	if (stdout.trim() !== `soundscaper-sndfile-tool 1 libsndfile-${SNDFILE_VERSION}`) {
		throw new Error('The native libsndfile version canary failed.');
	}
	await writeFile(join(scratch, 'input.pcm'), Buffer.alloc(512));
	for (const [argumentsForTool, signature] of [
		[['vox', '6000', '512', '2092'], 'RIFF'],
		[['encode', '3', '48000', '2', '24', '5', '64', '65536'], 'fLaC'],
		[['encode', '4', '48000', '2', '0', '6', '64', '65536'], 'OggS'],
		[['encode', '7', '48000', '2', '0', '160', '64', '65536'], 'OggS'],
	]) {
		await run(executable, argumentsForTool, { cwd: scratch, timeout: 5000 });
		const output = await readFile(join(scratch, 'output.audio'));
		if (output.toString('ascii', 0, 4) !== signature) throw new Error('The native libsndfile codec canary failed.');
		await rm(join(scratch, 'output.audio'));
	}
}

export async function stageDesktopSndfile({ repositoryRoot, runtimeRoot, desktopRoot, licenseRoot, target, sourceArchiveRoot }) {
	const temporary = await mkdtemp(join(tmpdir(), 'desktop-sndfile-'));
	try {
		const { executableName, executable, frontend, librarySource } = await buildDesktopSndfile({
			repositoryRoot, target, sourceArchiveRoot, scratch: temporary, payload: join(runtimeRoot, SNDFILE_RUNTIME_DIR),
		});
		const binary = describe(await readFile(executable));
		const manifest = Buffer.from(`${JSON.stringify({ version: SNDFILE_VERSION, protocol: 1, target, ...binary })}\n`);
		await writeFile(join(desktopRoot, SNDFILE_MANIFEST), manifest, { flag: 'wx' });
		const licenses = join(licenseRoot, SNDFILE_RUNTIME_DIR);
		await mkdir(licenses, { recursive: true });
		const descriptors = {};
		for (const name of SNDFILE_CORRESPONDING_SOURCE_FILES) {
			const directory = entries.some(([, archive]) => archive === name) ? temporary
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
