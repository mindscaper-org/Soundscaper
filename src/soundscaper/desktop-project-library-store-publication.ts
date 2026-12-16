/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import { admitProjectPublication, projectPublicationWarningOptions, type ProjectPublicationStore } from '../common/editor/storage/project-publication-options.ts';
import { snapshotSoundscaperDesktopProject } from './desktop-project-library-renderer-contract.ts';

/** Prepare and admit the exact detached document before handing it to the renderer. */
export async function snapshotSoundscaperDesktopStorePublication(
	store: ProjectPublicationStore,
	profile: EditorProjectRuntimeProfile,
	project: unknown,
	optionsValue: unknown = {},
) {
	const options = projectPublicationWarningOptions(optionsValue);
	options.signal?.throwIfAborted(); options.assertCurrent?.();
	const snapshot = snapshotSoundscaperDesktopProject(profile, project);
	await admitProjectPublication(store, snapshot.project, optionsValue);
	options.signal?.throwIfAborted(); options.assertCurrent?.();
	return Object.freeze({ snapshot, options });
}
