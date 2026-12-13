/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import filesystem, { mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('native startup reclamation preserves files replaced or restored after its filesystem inspection', { timeout: 15_000 }, async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-reclamation-file-identity-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const paths = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const start = (instanceId: string) => SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId },
	});
	const original = await start('original-files');
	const session = original.openSession(handshake);
	const save = async (label: string, publicationId: string, remove: boolean) => {
		const project = createSoundscaperProject({ id: `reclamation-${label}`, title: `Before ${label}` });
		const { metadataRevision } = await session.listProjects();
		await session.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision, expectedProject: null, project, bodies: [] });
		const saved = await session.finishPublication({ publicationId });
		if (remove) await session.deleteProject({ projectId: project.id, expectedMetadataRevision: saved.metadataRevision,
			expectedProject: { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 } });
		return { path: join(paths.projectsRoot, saved.project.metadataFile), saved };
	};
	const { stable, replaced, edited, missing, keeper } = await (async () => {
		try {
			const stable = await save('stable', '0'.repeat(48), true);
			const replaced = await save('replaced', '1'.repeat(48), true);
			const edited = await save('edited', '2'.repeat(48), true);
			const missing = await save('missing', '3'.repeat(48), true);
			const keeper = await save('current', '4'.repeat(48), false);
			return { stable, replaced, edited, missing, keeper };
		} finally { await original.close(); }
	})();
	using database = new DatabaseSync(paths.databasePath);
	// Retire the completed audit rows as history retention does before reclaiming their files.
	assert.equal(database.prepare("DELETE FROM publication_journal WHERE state = 'complete' AND project_id <> ?")
		.run(keeper.saved.project.projectId).changes, 4);
	await rm(missing.path);
	const changed = (saved: typeof keeper.saved) => saved.document.replace('Before', 'After ');
	const replacementText = changed(replaced.saved);
	const editedText = changed(edited.saved);
	assert.notEqual(replacementText, replaced.saved.document);
	assert.notEqual(editedText, edited.saved.document);
	assert.equal(Buffer.byteLength(replacementText), replaced.saved.project.byteLength);
	assert.equal(Buffer.byteLength(editedText), edited.saved.project.byteLength);

	const lstat = filesystem.lstat;
	const inspected = new Set<string>();
	const matches = () => Promise.all([
		matchesFile(replaced.path, replacementText),
		matchesFile(edited.path, editedText),
		matchesFile(missing.path, missing.saved.document),
	]);
	const probe = context.mock.method(filesystem, 'lstat', async (...args: Parameters<typeof lstat>) => {
		const path = String(args[0]);
		try {
			const details = await lstat(...args);
			if (!inspected.has(path) && path === replaced.path) {
				inspected.add(path);
				await rename(path, `${path}.previous`);
				await writeFile(path, replacementText, { flag: 'wx' });
			} else if (!inspected.has(path) && path === edited.path) {
				inspected.add(path);
				await writeFile(path, editedText);
				await utimes(path, 1, 1);
			}
			return details;
		} catch (error) {
			if (!inspected.has(path) && path === missing.path && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
				inspected.add(path);
				await writeFile(path, missing.saved.document, { flag: 'wx' });
			}
			throw error;
		}
	});
	syncBuiltinESMExports();
	const startup = await start('reclaiming-files').finally(() => { probe.mock.restore(); syncBuiltinESMExports(); });
	let afterReclamation: boolean[];
	try {
		assert.deepEqual(inspected, new Set([replaced.path, edited.path, missing.path]));
		const reopened = startup.openSession(handshake);
		assert.deepEqual(await reopened.readProjectBundle(keeper.saved.project.projectId), keeper.saved);
		await assert.rejects(readFile(stable.path), { code: 'ENOENT' });
		assert.equal(await readFile(`${replaced.path}.previous`, 'utf8'), replaced.saved.document);
		assert.equal(database.prepare('SELECT count(*) AS count FROM project_revisions').get()?.count, 1);
		afterReclamation = await matches();
	} finally { await startup.close(); }

	const restarted = await start('next-startup');
	try {
		assert.deepEqual({ afterReclamation, afterRestart: await matches() }, {
			afterReclamation: [true, true, true], afterRestart: [true, true, true],
		});
		assert.equal(database.prepare('SELECT count(*) AS count FROM storage_reclamation').get()?.count, 0);
	} finally { await restarted.close(); }
});

async function matchesFile(path: string, document: string): Promise<boolean> {
	try { return await readFile(path, 'utf8') === document; }
	catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false;
		throw error;
	}
}
