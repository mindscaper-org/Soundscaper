/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import filesystem, { lstat, mkdtemp, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';

import {
	createSoundscaperDesktopProjectLibraryHandshake,
	createSoundscaperDesktopProjectLibraryPaths,
} from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('ordinary native saves reuse existing real directories while checking live replacements', async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-publication-directories-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-save-directories' },
		onLeaseLost: () => undefined, testControl: null,
	});
	try {
		const session = main.openSession(handshake);
		const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
		const project = createSoundscaperProject({ id: 'existing-directory-project', title: 'Initial save' });
		let metadataRevision = 0;
		let expectedProject: { projectRevision: number; projectSha256: string } | null = null;
		const save = async (revision: number, title: string) => {
			const publicationId = (revision + 1).toString(16).padStart(48, '0');
			await session.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision, expectedProject,
				project: { ...project, revision, title }, bodies: [] });
			const saved = await session.finishPublication({ publicationId });
			metadataRevision = saved.metadataRevision;
			expectedProject = { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 };
			assert.equal(saved.project.name, title);
			assert.equal(saved.project.projectRevision, revision);
		};
		await save(0, project.title);
		const mkdir = context.mock.method(filesystem, 'mkdir', filesystem.mkdir);
		syncBuiltinESMExports();
		try {
			for (let revision = 1; revision <= 8; revision++) await save(revision, `Title ${String(revision)}`);
			const creationCalls = mkdir.mock.calls.filter(({ arguments: [path] }) => typeof path === 'string'
				&& (path === paths.libraryRoot || path.startsWith(`${paths.libraryRoot}${sep}`)));
			assert.equal(creationCalls.length, 0, 'every scoped directory already exists for a title-only save');
		} finally {
			mkdir.mock.restore();
			syncBuiltinESMExports();
		}
		const stage = join(paths.libraryRoot, 'stage');
		await rmdir(stage);
		await save(9, 'Create a missing stage directory');
		assert.equal((await lstat(stage)).isDirectory(), true);

		const displaced = join(paths.libraryRoot, 'displaced-media');
		for (const replaceDirectory of [
			() => symlink(displaced, paths.managedMediaRoot, process.platform === 'win32' ? 'junction' : 'dir'),
			() => writeFile(paths.managedMediaRoot, 'unexpected file'),
		]) {
			await rename(paths.managedMediaRoot, displaced);
			try {
				await replaceDirectory();
				await assert.rejects(save(10, 'Refuse a replaced media directory'), /publication scope contains a non-directory/u);
			} finally {
				await rm(paths.managedMediaRoot, { force: true });
				await rename(displaced, paths.managedMediaRoot);
			}
		}
		assert.equal((await session.readProjectBundle(project.id))?.project.name, 'Create a missing stage directory');
		await save(10, 'Retry after restoring the real media directory');
	} finally { await main.close(); }
});
