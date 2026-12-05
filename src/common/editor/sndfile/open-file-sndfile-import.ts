/* SPDX-License-Identifier: AGPL-3.0-only */

import { raceAbortableRead } from '../../foundation/abort-race.ts';
import { sndfilePcmContainerMimeType, type SndfilePcmImport } from '../sndfile-pcm-input.ts';
import { openBrowserSndfileImport } from './browser-sndfile-import.ts';

export async function openFileSndfileImport(file: Blob, signal: AbortSignal, stageRanged = false): Promise<SndfilePcmImport | null> {
	if (typeof Worker !== 'function' || file.size < 12) return null;
	const header = await raceAbortableRead(() => file.slice(0, 12).arrayBuffer(), signal);
	const prototype: unknown = Object.getPrototypeOf(file);
	const cloneable = prototype === Blob.prototype || typeof File === 'function' && prototype === File.prototype;
	if (!cloneable && !stageRanged) return null;
	if (header.byteLength === 12 && new DataView(header).getUint32(4) === 0x66747970) { // ftyp
		const { openAlacM4aImport } = await import('./open-alac-m4a-import.ts');
		return await openAlacM4aImport(file, signal, cloneable);
	}
	const mimeType = sndfilePcmContainerMimeType(new Uint8Array(header), file.size);
	if (!mimeType) return null;
	const open = (blob: Blob) => openBrowserSndfileImport(blob, mimeType, signal);
	if (cloneable) return await open(file);
	const { openStagedSndfileImport } = await import('./stage-sndfile-import.ts');
	return await openStagedSndfileImport(file, mimeType, signal, open);
}
