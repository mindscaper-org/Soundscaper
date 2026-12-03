/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { create } from 'tar';
import { fetchWbplusrust } from '../scripts/fetch-wbplusrust.mjs';
import { sha256 } from '../scripts/lib/verified-manifest-helpers.mjs';

async function fixture(context) {
	const repositoryRoot = await mkdtemp(join(tmpdir(), 'scape-wbplus-release-'));
	context.after(() => rm(repositoryRoot, { recursive: true, force: true }));
	const binary = Buffer.from('wbplusrust executable fixture');
	const archivePath = join(repositoryRoot, 'fixture.tar.gz');
	await writeFile(join(repositoryRoot, 'wbplusrust'), binary);
	await create({ cwd: repositoryRoot, file: archivePath, gzip: true }, ['wbplusrust']);
	const archive = await readFile(archivePath);
	const descriptor = bytes => ({ byteLength: bytes.length, sha256: sha256(bytes) });
	const release = { tag: 'v0.1.0', targets: { 'linux-x64': { archive: descriptor(archive), executable: descriptor(binary) } } };
	return { archive, binary, options: { repositoryRoot, release, platform: 'linux', architecture: 'x64' } };
}

test('downloads the pinned archive and reuses only a verified executable', async context => {
	const { archive, binary, options } = await fixture(context);
	const urls = [];
	const fetchImpl = async url => { urls.push(url); return new Response(archive); };
	const path = await fetchWbplusrust({ ...options, fetchImpl });
	assert.deepEqual(await readFile(path), binary);
	if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o111, 0o111);
	assert.equal(await fetchWbplusrust({ ...options, fetchImpl }), path);
	assert.equal(urls.length, 1);
	await writeFile(path, Buffer.alloc(binary.length));
	assert.equal(await fetchWbplusrust({ ...options, fetchImpl }), path);
	assert.deepEqual(await readFile(path), binary);
	assert.deepEqual(urls, Array(2).fill('https://github.com/mindscaper-org/wbplusrust/releases/download/v0.1.0/wbplusrust-linux-x64.tar.gz'));
});

test('rejects a wrong archive digest or a wrong executable digest without installing a file', async context => {
	const { archive, options } = await fixture(context);
	const destination = join(options.repositoryRoot, '.native-build/wbplusrust/v0.1.0/linux-x64');
	await assert.rejects(fetchWbplusrust({ ...options, fetchImpl: async () => new Response(Buffer.alloc(archive.length)) }), /archive digest mismatch/u);
	options.release.targets['linux-x64'].executable.sha256 = '0'.repeat(64);
	await assert.rejects(fetchWbplusrust({ ...options, fetchImpl: async () => new Response(archive) }), /executable digest mismatch/u);
	assert.deepEqual(await readdir(destination), []);
});

test('fails before requesting an asset for an unsupported platform', async context => {
	const { options } = await fixture(context);
	await assert.rejects(fetchWbplusrust({ ...options, platform: 'darwin', fetchImpl: () => assert.fail('Unexpected download') }), /Unsupported wbplusrust release target/u);
});
