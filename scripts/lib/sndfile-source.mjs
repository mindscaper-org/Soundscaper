/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { readBundledCodecSourceInput } from './bundled-codec-source-input.mjs';
import { fetchVerifiedDesktopBundledCodecSource } from './desktop-bundled-codec-corresponding-source.mjs';

const run = promisify(execFile);
export const SNDFILE_VERSION = '1.2.2';
export const SNDFILE_ARCHIVE_NAME = `libsndfile-${SNDFILE_VERSION}.tar.gz`;
const archiveSource = {
	fileName: SNDFILE_ARCHIVE_NAME,
	byteLength: 684875,
	sha256: 'ffe12ef8add3eaca876f04087734e6e8e029350082f3251f565fa9da55b52121',
	url: `https://codeload.github.com/libsndfile/libsndfile/tar.gz/refs/tags/${SNDFILE_VERSION}`,
};
export const SNDFILE_CUE_PATCH = 'wavlike-cue-label.patch';
const describe = (bytes) => ({ byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') });

export async function readSndfileSourceArchive(sourceArchiveRoot) {
	const bytes = sourceArchiveRoot ? await readFile(join(sourceArchiveRoot, SNDFILE_ARCHIVE_NAME))
		: await readBundledCodecSourceInput({ fileName: SNDFILE_ARCHIVE_NAME, maximumBytes: archiveSource.byteLength,
			readRemote: () => fetchVerifiedDesktopBundledCodecSource(archiveSource) });
	const actual = describe(bytes);
	if (actual.byteLength !== archiveSource.byteLength || actual.sha256 !== archiveSource.sha256) {
		throw new Error('The libsndfile source archive failed verification.');
	}
	return bytes;
}

export async function prepareSndfileSource({ repositoryRoot, directory, sourceArchiveRoot }) {
	const bytes = await readSndfileSourceArchive(sourceArchiveRoot);
	const archive = join(directory, SNDFILE_ARCHIVE_NAME);
	await writeFile(archive, bytes);
	await run('cmake', ['-E', 'tar', 'xf', archive], { cwd: directory });
	const source = join(directory, `libsndfile-${SNDFILE_VERSION}`);
	await run('git', ['apply', '--unidiff-zero', join(repositoryRoot, 'native/sndfile-tool', SNDFILE_CUE_PATCH)], {
		cwd: source, env: { ...process.env, GIT_CEILING_DIRECTORIES: directory },
	});
	return source;
}
