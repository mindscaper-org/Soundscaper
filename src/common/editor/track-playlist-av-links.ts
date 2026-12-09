/* SPDX-License-Identifier: AGPL-3.0-only */
import { resolveRuntimeClipProjection } from './runtime-clip-projection.ts';
import { record } from './track-playlist-records.ts';

type Data = Record<string, unknown>;

const SUSPENDED_PICTURE = 'org.soundscaper.trackPlaylistPicture';

/** Store only links this switch detached. Older readers retain the clip extension. */
export function rememberTrackPlaylistPictureLinks(clips: readonly Data[], suspended: ReadonlyMap<unknown, string>): void {
	if (!suspended.size) return;
	for (const clip of clips) {
		const pictureClipId = suspended.get(clip.avLinkId);
		if (!pictureClipId) continue;
		clip.opaqueExtensions = { ...record(clip.opaqueExtensions), [SUSPENDED_PICTURE]: pictureClipId };
	}
}

/** Preserve existing pairs and remember links suspended by this arrangement switch. */
export function reconcileTrackPlaylistAvLinks(project: Data, track: Data, outgoing: readonly Data[],
	others: readonly Data[], incoming: readonly Data[], respectPictureLock: boolean): ReadonlyMap<unknown, string> {
	const outgoingLinks = new Set(outgoing.map(clip => clip.avLinkId).filter(id => typeof id === 'string' && id));
	const suspended = new Map<unknown, string>();
	if (outgoingLinks.size === 0 && !incoming.some(clip => clip.avLinkId)) return suspended;
	const picturesById = new Map(others.filter(clip => clip.kind === 'video').map(clip => [clip.id, clip]));
	const partnersByLink = new Map<unknown, Data | null>();
	for (const clip of others) if (clip.avLinkId) {
		partnersByLink.set(clip.avLinkId, partnersByLink.has(clip.avLinkId) ? null : clip);
	}
	const owners = new Map<unknown, Data>();
	for (const pictureTrack of project.tracks as Data[]) {
		if (pictureTrack.type !== 'video') continue;
		for (const id of pictureTrack.clipIds as unknown[]) owners.set(id, pictureTrack);
	}
	const retained = new Set<unknown>();
	const retainedPictures = new Set<unknown>();
	for (const clip of incoming) {
		const linkId = clip.avLinkId;
		if (typeof linkId !== 'string' || !linkId) continue;
		const extensions = record(clip.opaqueExtensions);
		const binding = extensions?.[SUSPENDED_PICTURE];
		const savedPictureId = typeof binding === 'string' ? binding : null;
		if (extensions) delete extensions[SUSPENDED_PICTURE];
		const partner = partnersByLink.has(linkId) ? partnersByLink.get(linkId) : picturesById.get(savedPictureId);
		const picture = partner?.kind === 'video' && (!savedPictureId || partner.id === savedPictureId)
			&& (!partner.avLinkId || partner.avLinkId === linkId || outgoingLinks.has(partner.avLinkId)) ? partner : null;
		const pictureTrack = picture && owners.get(picture.id);
		if (!picture || !pictureTrack?.laneGroupId || pictureTrack.laneGroupId !== track.laneGroupId
			|| !aligned(project, clip, picture) || retained.has(linkId) || retainedPictures.has(picture.id)) {
			clip.avLinkId = null;
			continue;
		}
		if (picture.avLinkId !== linkId) {
			assertPictureUnlocked(pictureTrack);
			rememberDetachment(picture);
			picture.avLinkId = linkId;
		}
		retained.add(linkId);
		retainedPictures.add(picture.id);
	}
	for (const clip of others) {
		const linkId = clip.avLinkId;
		if (typeof linkId !== 'string' || !outgoingLinks.has(linkId) || retained.has(linkId)) continue;
		assertPictureUnlocked(owners.get(clip.id));
		rememberDetachment(clip);
		clip.avLinkId = null;
	}
	return suspended;

	function assertPictureUnlocked(owner: Data | undefined): void {
		if (respectPictureLock && owner?.locked) throw new RangeError('Unlock the linked picture track before changing this audio playlist.');
	}

	function rememberDetachment(picture: Data): void {
		if (picture.kind === 'video' && typeof picture.id === 'string' && typeof picture.avLinkId === 'string') {
			suspended.set(picture.avLinkId, picture.id);
		}
	}
}

function aligned(project: Data, audio: Data, picture: Data): boolean {
	if (audio.anchor !== 'sample') return false;
	const audioRange = resolveRuntimeClipProjection(project, audio);
	const videoRange = resolveRuntimeClipProjection(project, picture);
	return audioRange.timelineStartFrame === videoRange.timelineStartFrame && audioRange.timelineEndFrame === videoRange.timelineEndFrame;
}
