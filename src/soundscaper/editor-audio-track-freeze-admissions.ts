/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioTrackFreezeV1 } from '../common/editor/audio-track-freeze-v21.ts';
import type { FreezePcmAuthority, FreezePcmSourceBinding } from './editor-audio-track-freeze-pcm.ts';

export interface FreezeAdmission {
	readonly trackId: string;
	readonly freeze: AudioTrackFreezeV1;
	readonly derivedSourceContentSha256: string;
	readonly sourceBindings: ReadonlyMap<string, FreezePcmSourceBinding>;
	readonly sourceAuthorities: readonly FreezePcmAuthority[] | null;
	readonly sourceContentIdentities: readonly Readonly<{ sourceId: string; contentSha256: string }>[];
}

/** Hold verified renders by their owning project and retire only the exact admission. */
export function createSoundscaperFreezeAdmissions() {
	const byProject = new Map<string, Map<string, FreezeAdmission>>();
	return { forProject, admit, remove, clear: () => byProject.clear() };

	function forProject(projectId: string): ReadonlyMap<string, FreezeAdmission> | undefined {
		return byProject.get(projectId);
	}

	function admit(projectId: string, key: string, admission: FreezeAdmission): () => void {
		let entries = byProject.get(projectId);
		if (!entries) {
			entries = new Map();
			byProject.set(projectId, entries);
		}
		entries.set(key, admission);
		return () => { remove(projectId, key, admission); };
	}

	function remove(projectId: string, key: string, admission: FreezeAdmission): boolean {
		const entries = byProject.get(projectId);
		if (entries?.get(key) !== admission) return false;
		entries.delete(key);
		if (!entries.size) byProject.delete(projectId);
		return true;
	}
}
