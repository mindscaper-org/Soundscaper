/* SPDX-License-Identifier: AGPL-3.0-only */

import { confirmFileSizeWarning } from '../common/editor/controller/shared/file-size-warning.ts';
import { MAXIMUM_PROJECT_PUBLICATION_DOCUMENT_BYTES } from '../common/editor/project-publication-admission.ts';
import type { EditorProjectRuntimeProfile } from '../common/editor/project-runtime-profile.ts';
import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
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
	let needsNativeWarning = false;
	if (snapshot.byteLength > MAXIMUM_PROJECT_PUBLICATION_DOCUMENT_BYTES) {
		const storeDocument = serializeScapeProjectDocument(snapshot.project);
		needsNativeWarning = storeDocument !== snapshot.document
			&& new TextEncoder().encode(storeDocument).byteLength < snapshot.byteLength;
	}
	await admitProjectPublication(store, snapshot.project, optionsValue);
	if (needsNativeWarning) {
		await confirmFileSizeWarning(snapshot.byteLength, MAXIMUM_PROJECT_PUBLICATION_DOCUMENT_BYTES, 'Project document', options);
	}
	options.signal?.throwIfAborted(); options.assertCurrent?.();
	return Object.freeze({ snapshot, options });
}
