/* SPDX-License-Identifier: AGPL-3.0-only */

import type { PROJECT_SCHEMA_VERSION, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../common/editor/project-schema-identity.ts';

export interface SoundscaperDesktopProjectSummary {
	readonly schemaFamily: typeof SOUNDSCAPER_PROJECT_SCHEMA_FAMILY;
	readonly schemaVersion: typeof PROJECT_SCHEMA_VERSION;
	readonly id: string;
	readonly title: string;
	readonly revision: number;
	readonly updatedAt: string;
}

export interface SoundscaperDesktopCatalogSnapshot {
	readonly metadataRevision: number;
	readonly projects: readonly Readonly<SoundscaperDesktopProjectSummary>[];
}

/** Use the admitted order first. Build the lookup only when a refresh moves a row. */
export function createSoundscaperDesktopPriorSummaryLookup(projects: SoundscaperDesktopCatalogSnapshot['projects']) {
	let byId: ReadonlyMap<string, Readonly<SoundscaperDesktopProjectSummary>> | undefined;
	return (id: unknown, index: number) => {
		if (typeof id !== 'string') return undefined;
		const samePosition = projects[index];
		if (samePosition?.id === id) return samePosition;
		byId ??= new Map(projects.map(project => [project.id, project]));
		return byId.get(id);
	};
}
