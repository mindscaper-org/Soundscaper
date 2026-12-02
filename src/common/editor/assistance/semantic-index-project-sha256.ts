/* SPDX-License-Identifier: AGPL-3.0-only */

import { canonicalJsonSha256 } from '../../canonical-json-sha256.ts';
import { serializeScapeProjectDocument } from '../scape-project-document.ts';

/** Index authority survives a reload that renumbers otherwise identical project content. */
export function semanticIndexProjectSha256(project: unknown): string {
	const document = JSON.parse(serializeScapeProjectDocument(project)) as Record<string, unknown>;
	delete document.revision;
	delete document.updatedAt;
	delete document.selection;
	delete document.view;
	return canonicalJsonSha256(document);
}
