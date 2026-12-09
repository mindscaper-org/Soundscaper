/* SPDX-License-Identifier: AGPL-3.0-only */

import type { FramescaperProject } from './editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from './editor-project-runtime-profile.ts';
import { createFramescaperScapeNativeRuntime, type FramescaperScapeNativeStore } from './editor-scape-native.ts';

/** Export an editable still or sequence through the Framescaper v1 archive owner. */
export function exportFramescaperPhotoHandoffArchive(
	project: FramescaperProject,
	store: FramescaperScapeNativeStore,
	options: Readonly<{ signal: AbortSignal; maximumBlobBytes: number; assertCurrent: () => void }>,
) {
	return createFramescaperScapeNativeRuntime(FRAMESCAPER_PROJECT_RUNTIME_PROFILE).exportScapeProject(project, store, options);
}
