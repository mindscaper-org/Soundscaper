/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

import { SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS } from '../src/soundscaper/editor-native-plugin-state.ts';
import { tracktionSavedPluginStatePath } from '../src/soundscaper/tracktion-saved-plugin-projection.ts';

/** The detached snapshot is private to the command. Its staged bytes must still match the digest. */
export async function readTracktionEffectState(projectDirectory: string, digest: string): Promise<Uint8Array> {
	if (!/^[a-f0-9]{64}$/u.test(digest)) throw new TypeError('Invalid Tracktion effect state digest.');
	const file = await open(join(projectDirectory, tracktionSavedPluginStatePath(digest)), 'r');
	try {
		const stat = await file.stat();
		const { size } = stat;
		if (!stat.isFile() || size > SOUNDSCAPER_NATIVE_PLUGIN_STATE_LIMITS.maximumStateBytes) {
			throw new Error('The staged Tracktion plug-in state has an invalid size.');
		}
		const bytes = new Uint8Array(size);
		for (let offset = 0; offset < size;) {
			const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
			if (!bytesRead) throw new Error('The staged Tracktion plug-in state was truncated.');
			offset += bytesRead;
		}
		if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('The staged Tracktion plug-in state changed.');
		return bytes;
	} finally { await file.close(); }
}
