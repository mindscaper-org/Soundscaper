/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioSourceLeaf } from '../common/editor/project-media-types.ts';
import type { StorageRecord } from '../common/editor/storage/media-records.ts';
import type { SourcePcmReadSession, SourceReadOptions } from '../common/editor/storage/source-read-repository.ts';
import { openTracktionWavSource } from './tracktion-wav-source.ts';

interface SourceReadProvider {
	openSourceReadSession(sourceId: string, options: SourceReadOptions): Promise<SourcePcmReadSession | null>;
}

/** Pin one stored source generation for positional reads by the worker-owned Edit. */
export function openTracktionStoredPcmSource(source: AudioSourceLeaf, store: SourceReadProvider, expectedSource: StorageRecord) {
	let opening: Promise<SourcePcmReadSession | null> | undefined;
	return openTracktionWavSource(source, source.chunkFrames, async ({ index }, signal) => {
		opening ??= store.openSourceReadSession(source.storageKey, { signal, expectedSource });
		const session = await opening;
		if (!session) throw new Error('The Tracktion PCM source is unavailable.');
		signal.throwIfAborted();
		return (await session.chunk(index, { signal })).channels;
	}, async () => {
		const session = await opening?.catch(() => undefined);
		await session?.release();
	});
}
