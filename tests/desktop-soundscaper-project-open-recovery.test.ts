/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { offerProjectOpenRecovery, type ProjectOpenRecoveryRuntime } from '../src/common/editor/controller/document/project-open-recovery.ts';
import { hasSoundscaperProjectOpenRecovery } from '../src/soundscaper/editor-project-recovery-binding.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const REVISION_MISMATCH = 'Soundscaper desktop baseline current project revision is missing or inconsistent';

for (const failure of ['revision-row-size', 'immutable-file-size', 'closed-session'] as const) {
	void test(`native open handles ${failure} with the appropriate recovery notice`, async context => {
		const root = await mkdtemp(join(tmpdir(), 'soundscaper-open-recovery-'));
		const paths = createSoundscaperDesktopProjectLibraryPaths(root);
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const main = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath: root, handshake,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-recovery' }, onLeaseLost() {}, testControl: null,
		}).catch(async (error: unknown) => { await rm(root, { recursive: true, force: true }); throw error; });
		const shadow = createSoundscaperEphemeralProjectStore();
		context.after(async () => {
			try { await main.close(); } finally {
				try { await shadow.close(); } finally { await rm(root, { recursive: true, force: true }); }
			}
		});
		const session = main.openSession(handshake);
		const original = createSoundscaperProject({ id: 'native-open-recovery', title: 'Saved programme' });
		const publicationId = 'c'.repeat(48);
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: original, bodies: [] });
		const published = await session.finishPublication({ publicationId });
		assert.deepEqual(await session.readProjectBundle(original.id), published);
		if (failure === 'revision-row-size') {
			using database = new DatabaseSync(paths.databasePath);
			const update = database.prepare('UPDATE project_revisions SET byte_length = byte_length + 1 WHERE project_id = ? AND project_revision = ?');
			assert.equal(update.run(original.id, published.project.projectRevision).changes, 1);
		} else if (failure === 'immutable-file-size') {
			await appendFile(join(paths.libraryRoot, 'projects', published.project.metadataFile), ' ');
		} else {
			await session.close();
		}
		const error = await session.readProjectBundle(original.id).then(() => assert.fail('Ordinary native reopen accepted a corrupt project.'), (error: unknown) => error);
		assert.ok(error instanceof Error);
		if (failure === 'revision-row-size') assert.equal(error.message, REVISION_MISMATCH);
		else assert.match(error.message, failure === 'immutable-file-size' ? /immutable file byte length changed/u : /main session is closed/u);
		assert.deepEqual(main.readProjectRecoveryCandidates(original.id).map(({ kind, project }) => [kind, project]), [['current', original]]);
		let candidateReads = 0;
		const store = {
			readProjectRecoveryCandidates: (projectId: string) => {
				candidateReads += 1;
				return Promise.resolve(main.readProjectRecoveryCandidates(projectId));
			},
			getSourceMetadata: shadow.getSourceMetadata.bind(shadow), readSourceChunks: shadow.readSourceChunks.bind(shadow),
		};
		const runtime: ProjectOpenRecoveryRuntime = { state: {},
			onProjectOpenFailure: (projectId, error) => hasSoundscaperProjectOpenRecovery(store, projectId, error),
		};
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, error), failure !== 'closed-session');
		if (failure === 'closed-session') {
			assert.equal(runtime.state.projectRecovery, undefined);
			return;
		}
		assert.deepEqual(runtime.state.projectRecovery, { projectId: original.id, message: error.message, requestId: 1 });
		if (failure !== 'revision-row-size') return;

		const wrapped = new Error(`Error invoking remote method '${CHANNELS.readProjectBundle}': ${String(error)}`);
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, wrapped), true);
		assert.deepEqual(runtime.state.projectRecovery, { projectId: original.id, message: wrapped.message, requestId: 2 });
		const denied = new DOMException(error.message, 'NotAllowedError');
		const beforeDenied = candidateReads;
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, denied), false);
		assert.equal(candidateReads, beforeDenied);
		assert.equal(await offerProjectOpenRecovery(runtime, 'unavailable-project', error), false);
		const transport = new Error(`Error invoking remote method '${CHANNELS.beginPublication}': ${String(error)}`);
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, transport), false);
		assert.equal(runtime.state.projectRecovery?.requestId, 2);
	});
}
