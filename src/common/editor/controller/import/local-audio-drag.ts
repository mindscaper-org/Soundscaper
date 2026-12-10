/* SPDX-License-Identifier: AGPL-3.0-only */

export const LOCAL_AUDIO_DRAG_TYPE = 'application/x-soundscaper-local-audio';
type ReadFile = () => Promise<File>;
let active: Readonly<{ token: string; read: ReadFile }> | null = null;

/** Expose a single-use token to the timeline and keep the granted file in this window. */
export function beginLocalAudioDrag(transfer: Pick<DataTransfer, 'setData'>, read: ReadFile): () => void {
	const token = crypto.randomUUID();
	transfer.setData(LOCAL_AUDIO_DRAG_TYPE, token);
	const drag = { token, read };
	active = drag;
	return () => { if (active === drag) active = null; };
}

export function takeLocalAudioDrag(transfer: Pick<DataTransfer, 'getData'>): ReadFile | null {
	const drag = active;
	if (!drag || transfer.getData(LOCAL_AUDIO_DRAG_TYPE) !== drag.token) return null;
	active = null;
	return drag.read;
}
