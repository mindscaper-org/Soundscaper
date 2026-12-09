/* SPDX-License-Identifier: AGPL-3.0-only */

interface ClipDragMenuItem {
	readonly id?: string;
	readonly label: string;
	readonly shortcut?: string;
	readonly disabled?: boolean;
	readonly items?: readonly ClipDragMenuItem[];
	onClick?(): unknown;
}

interface ClipDragMenuInput {
	readonly project: Readonly<{
		tracks: readonly Readonly<{ id: string; name: string; type: string; clipIds?: readonly string[]; locked?: boolean }>[];
		clips: readonly Readonly<{ id: string; kind: string }>[];
	}>;
	readonly clipId: string | null | undefined;
	readonly blocked: boolean;
	readonly copy: Readonly<{ selectTrackClips: string; moveClipPreserveTime: string }>;
	select(clipIds: readonly string[], trackId: string): unknown;
	move(clipId: string, trackId: string): unknown;
}

/** Menu equivalents for whole-track and time-preserving header drags. */
export function createClipDragMenuItems(input: ClipDragMenuInput): readonly ClipDragMenuItem[] {
	const clip = input.project.clips.find((item) => item.id === input.clipId);
	const source = input.project.tracks.find((track) => track.clipIds?.includes(clip?.id ?? ''));
	if (!clip || !source?.clipIds) return [];
	const destinations = input.project.tracks.filter((track) => (
		track.id !== source.id && track.type === (['image', 'still', 'generator'].includes(clip.kind) ? 'video' : clip.kind) && Array.isArray(track.clipIds)
	));
	const moveBlocked = input.blocked || source.locked === true;
	const moveItems = destinations.map(track => {
		const disabled = moveBlocked || track.locked === true;
		return {
			id: `clip-move-preserve-time-${encodeURIComponent(track.id)}`,
			label: track.name,
			disabled,
			...(!disabled ? { onClick: () => input.move(clip.id, track.id) } : {}),
		};
	});
	return [{
		id: 'clip-select-track-clips',
		label: input.copy.selectTrackClips,
		shortcut: 'Shift+drag',
		disabled: input.blocked,
		onClick: () => input.select(source.clipIds ?? [], source.id),
	}, {
		id: 'clip-move-preserve-time',
		label: input.copy.moveClipPreserveTime,
		disabled: moveItems.every(item => item.disabled),
		items: moveItems,
	}];
}
