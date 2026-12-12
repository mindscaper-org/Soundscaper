/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { SoundscaperDesktopProjectLibraryMainSession } from '../../desktop/soundscaper-project-library-main-session.ts';
import type { SoundscaperDesktopProjectLibraryTransferBundle } from '../../desktop/soundscaper-project-library-transfer-contract.ts';
import type { SoundscaperDesktopProjectLibraryRenderer } from '../../src/soundscaper/desktop-project-library-renderer.ts';
import type { createSoundscaperProjectStore } from '../../src/soundscaper/editor-project-store.ts';
import type { SoundscaperProject } from '../../src/soundscaper/editor-project-validation.ts';

export async function assertColdFreezeShadowReceiptRefused(context: TestContext, {
	reopened, reopenedStore, session, project, visible,
}: Readonly<{
	reopened: SoundscaperDesktopProjectLibraryRenderer;
	reopenedStore: ReturnType<typeof createSoundscaperProjectStore>;
	session: SoundscaperDesktopProjectLibraryMainSession;
	project: SoundscaperProject;
	visible: Readonly<SoundscaperDesktopProjectLibraryTransferBundle>;
}>): Promise<void> {
	const repository = reopenedStore.projectRepository;
	assert.ok(repository.createForScapeImportIfAbsent);
	await repository.createForScapeImportIfAbsent(project);
	assert.ok(repository.saveIfCurrent);
	type SaveIfCurrent = NonNullable<typeof repository.saveIfCurrent>;
	const save = context.mock.method(repository as typeof repository & { saveIfCurrent: SaveIfCurrent }, 'saveIfCurrent',
		async (...[, changedProject]: Parameters<SaveIfCurrent>) => ({ ...changedProject, title: 'Different local title' }));
	try {
		await assert.rejects(reopened.readProject(project.id), (error: unknown) => error instanceof AggregateError
			&& error.errors[0] instanceof Error && /shadow changed its desktop project document/u.test(error.errors[0].message)
			&& error.errors[1] instanceof Error && /retained by a saved project or revision/u.test(error.errors[1].message));
	} finally {
		save.mock.restore();
	}
	assert.equal(save.mock.callCount(), 1);
	assert.deepEqual(await reopenedStore.loadProject(project.id), project);
	assert.deepEqual(await session.readProjectBundle(project.id), visible);
}
