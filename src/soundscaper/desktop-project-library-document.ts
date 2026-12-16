/* SPDX-License-Identifier: AGPL-3.0-only */

import { projectDeclaresScapeLiteralKeys } from '../common/editor/scape-literal-json-keys.ts';
import { serializeScapeProjectDocument } from '../common/editor/scape-project-document.ts';
import type { SoundscaperProject } from './editor-project-validation.ts';

/** Use Scape encoding for binary and escaped-key fields in a validated, detached project. */
export function serializeSoundscaperDesktopProject(project: SoundscaperProject): string {
	return projectDeclaresScapeLiteralKeys(project) || hasOpaqueBinary(project)
		? serializeScapeProjectDocument(project) : JSON.stringify(project);
}

function hasOpaqueBinary(value: unknown): boolean {
	if (value instanceof Uint8Array || value instanceof ArrayBuffer) return true;
	if (!value || typeof value !== 'object') return false;
	return (Array.isArray(value) ? value : Object.values(value)).some(hasOpaqueBinary);
}
