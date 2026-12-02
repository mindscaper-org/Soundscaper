/* SPDX-License-Identifier: AGPL-3.0-only */

import { chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extract } from 'tar';
import { downloadCiBytes } from './lib/ci-download-retry.mjs';
import { readStagedRegularFile, sha256, verifyDescriptorBytes } from './lib/verified-manifest-helpers.mjs';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '..');
const RELEASE_MANIFEST = new URL('../config/wbplusrust-release.json', import.meta.url);
const RELEASE_ROOT = 'https://github.com/mindscaper-org/wbplusrust/releases/download';
const PLATFORM_NAMES = new Map([['linux', 'linux'], ['darwin', 'mac'], ['win32', 'win']]);

export async function fetchWbplusrust({
	repositoryRoot = REPOSITORY_ROOT, release,
	platform = process.platform, architecture = process.arch, fetchImpl,
} = {}) {
	const { tag, targets } = release ?? JSON.parse(await readFile(RELEASE_MANIFEST, 'utf8'));
	const target = `${PLATFORM_NAMES.get(platform)}-${architecture}`;
	const pin = Object.hasOwn(targets, target) ? targets[target] : null;
	if (!pin) throw new Error(`Unsupported wbplusrust release target ${platform}/${architecture}.`);
	if (!/^v\d+\.\d+\.\d+$/u.test(tag)) throw new Error('Invalid wbplusrust release tag.');

	const executable = platform === 'win32' ? 'wbplusrust.exe' : 'wbplusrust';
	const directory = resolve(repositoryRoot, '.native-build/wbplusrust', tag, target);
	const destination = join(directory, executable);
	if (await isPinnedExecutable(destination, pin.executable)) return destination;

	await mkdir(directory, { recursive: true });
	const scratch = await mkdtemp(join(directory, 'download-'));
	try {
		const filename = `wbplusrust-${target}.tar.gz`;
		const bytes = await downloadCiBytes(`${RELEASE_ROOT}/${tag}/${filename}`, {
			maximumBytes: pin.archive.byteLength, fetchImpl,
		});
		verifyDescriptorBytes(bytes, pin.archive, 'wbplusrust release archive');
		const file = join(scratch, filename);
		await writeFile(file, bytes, { flag: 'wx' });
		await extract({
			file, cwd: scratch, strict: true,
			filter: (path, entry) => path === executable && entry.type === 'File',
		}, [executable]);
		const staged = join(scratch, executable);
		verifyDescriptorBytes(await readStagedRegularFile(staged, executable), pin.executable, 'wbplusrust release executable');
		await chmod(staged, 0o755);
		await rename(staged, destination);
		return destination;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

async function isPinnedExecutable(path, pin) {
	const metadata = await lstat(path).catch(error => {
		if (error.code === 'ENOENT') return null;
		throw error;
	});
	return metadata?.isFile() && metadata.size === pin.byteLength
		&& (process.platform === 'win32' || (metadata.mode & 0o100) !== 0)
		&& sha256(await readFile(path)) === pin.sha256;
}

if (import.meta.main) console.log(await fetchWbplusrust());
