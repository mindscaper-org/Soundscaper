/* SPDX-License-Identifier: AGPL-3.0-only */

import { admitCrossProductHandoffLaunchIntent } from '../src/common/cross-product-handoff-intent.ts';
import { parseScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';
import { convertCrossProductEditableCopy } from '../src/common/transfer/cross-product-handoff-conversion.ts';

interface CommittedDocument {
	readonly document: string;
	readonly project: Readonly<{ projectId: string; projectRevision: number }>;
}

/** The desktop archive copy is based on the committed library document. */
export async function convertTracktionDesktopCopy(value: unknown,
	readProject: (id: string) => PromiseLike<CommittedDocument | null>) {
	const intent = admitCrossProductHandoffLaunchIntent(value);
	if (intent.source.schemaFamily !== 'soundscaper' || intent.destination.schemaFamily !== 'framescaper') {
		throw new RangeError('Soundscaper desktop can create an editable Framescaper copy.');
	}
	const snapshot = await readProject(intent.source.projectId);
	if (!snapshot || snapshot.project.projectId !== intent.source.projectId
		|| snapshot.project.projectRevision !== intent.sourceRevision) {
		throw new RangeError('The editable copy requires the exact committed project revision.');
	}
	return convertCrossProductEditableCopy({ intent, sourceProject: parseScapeProjectDocument(snapshot.document) });
}
