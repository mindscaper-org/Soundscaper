/* SPDX-License-Identifier: AGPL-3.0-only */

/** Inactive playlists share track identities; snapshots retain their own complete track graph. */
export function retainedClipEffectRacks(project: unknown): unknown[] {
	const racks: unknown[] = [];
	for (const clip of array(record(project)?.clips)) {
		const effects = record(clip)?.effects;
		if (effects !== undefined) racks.push(effects);
	}
	for (const { effects } of inactiveTrackPlaylistClips(project)) {
		if (effects !== undefined) racks.push(effects);
	}
	return racks;
}

export function* inactiveTrackPlaylistClips(project: unknown): Iterable<Readonly<Record<string, unknown>>> {
	const metadata = record(record(project)?.metadata);
	for (const collection of array(metadata?.trackPlaylists)) {
		for (const playlist of array(record(collection)?.playlists)) {
			for (const value of array(record(record(playlist)?.state)?.clips)) {
				const clip = record(value);
				if (clip) yield clip;
			}
		}
	}
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}
function array(value: unknown): readonly unknown[] { return Array.isArray(value) ? value : []; }
