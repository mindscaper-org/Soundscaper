/* SPDX-License-Identifier: AGPL-3.0-only */

import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';

export interface TracktionDesktopArchiveUpload<Result> {
	begin(maximumBytes: number): Promise<Readonly<{ writeId: string; chunkSize: number }>>;
	write(request: Readonly<{ writeId: string; offset: number; bytes: Uint8Array }>): Promise<Readonly<{ nextOffset: number }>>;
	finish(writeId: string): Promise<Readonly<{ byteLength: number; result: Result }>>;
	abort(writeId: string): Promise<boolean>;
}

export function serializeTracktionOperations() {
	let tail = Promise.resolve();
	return <Value>(operation: () => Promise<Value>): Promise<Value> => {
		const result = tail.then(operation);
		tail = result.then(() => undefined, () => undefined);
		return result;
	};
}

export async function uploadDesktopTracktionArchive<Result>(upload: TracktionDesktopArchiveUpload<Result>,
	project: SoundscaperProject, store: AudioEditorProjectStore | null, signal?: AbortSignal,
	includeNativePluginState = false, pcm?: Readonly<{ omitMedia: (sourceId: string) => boolean }>): Promise<Result> {
	const { createDesktopPreparedSave } = await import('../common/editor/file-save-stream.ts');
	let completed: Awaited<ReturnType<TracktionDesktopArchiveUpload<Result>['finish']>> | undefined;
	const destination = createDesktopPreparedSave({ signal, fileName: 'Tracktion project', target: { id: 'tracktion' }, bridge: {
		beginWrite: ({ maximumSize }) => {
			if (maximumSize === undefined) throw new TypeError('A Tracktion archive requires a byte limit.');
			return upload.begin(maximumSize);
		},
		writeChunk: ({ bytes, ...request }) => upload.write({ ...request,
			bytes: bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice() }),
		abortWrite: (id) => upload.abort(id),
		async finishWrite(id) {
			const abort = () => { void upload.abort(id).catch(() => undefined); };
			signal?.addEventListener('abort', abort, { once: true });
			try {
				signal?.throwIfAborted();
				completed = await upload.finish(id);
				return { byteLength: completed.byteLength };
			} finally { signal?.removeEventListener('abort', abort); }
		},
	} });
	try {
		if (pcm) {
			const { writeTracktionPlaybackPcm } = await import('./tracktion-playback-pcm.ts');
			let writer: WritableStreamDefaultWriter<Uint8Array> | undefined;
			try {
				await writeTracktionPlaybackPcm(project, store, async bytes => {
					const target = (await destination.createWritable(bytes, 'maximum')).getWriter();
					writer = target;
					return async chunk => { await target.write(chunk); };
				}, signal, pcm.omitMedia);
				await writer?.close();
			} finally { writer?.releaseLock(); }
		} else {
			if (!store) throw new Error('The Tracktion archive requires a media store.');
			const { exportScapeProject } = await import('../common/editor/scape-project.js');
			const options = { signal, createWritable: (bytes: number) => destination.createWritable(bytes, 'maximum') };
			if (includeNativePluginState) {
				const { adaptSoundscaperScapeNativePluginStateStore, createSoundscaperNativePluginStateScapeExtension } = await import('./editor-native-plugin-state-scape.ts');
				await exportScapeProject(project, adaptSoundscaperScapeNativePluginStateStore(store), {
					...options, projectAssetExtension: createSoundscaperNativePluginStateScapeExtension(),
				});
			} else await exportScapeProject(project, store, options);
		}
		await destination.commit();
	} catch (error) {
		await destination.abort(error);
		signal?.throwIfAborted();
		throw error;
	}
	if (!completed) throw new Error('Tracktion did not consume the project archive.');
	return completed.result;
}
