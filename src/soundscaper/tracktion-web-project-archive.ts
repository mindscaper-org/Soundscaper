/* SPDX-License-Identifier: AGPL-3.0-only */

import { FileSizeWarningRequiredError } from '../common/editor/controller/shared/file-size-warning.ts';
import { SCAPE_MIME_TYPE } from '../common/editor/scape-project-format.ts';
import { exportScapeProject } from '../common/editor/scape-project.js';
import type { AudioEditorProjectStore } from '../common/editor/storage.js';
import type { SoundscaperProject } from './editor-project-validation.ts';
import {
	tracktionWebPlaybackArchiveBytes, TracktionWebPlaybackCapacityError,
} from './tracktion-web-playback-capacity.ts';

const smallArchiveBytes = 65 * 1024 * 1024;

export async function withWebTracktionArchive<Result>(project: SoundscaperProject, store: AudioEditorProjectStore,
	signal: AbortSignal | undefined, consume: (archive: Blob) => Promise<Result>): Promise<Result | null> {
	try {
		const { blob } = await exportScapeProject(project, store, { signal, maximumBlobBytes: smallArchiveBytes });
		signal?.throwIfAborted();
		if (!blob) throw new Error('Soundscaper could not stage the project for Tracktion.');
		return await consume(blob);
	} catch (error) {
		if (error instanceof TracktionWebPlaybackCapacityError) return null;
		if (!(error instanceof FileSizeWarningRequiredError)) throw error;
		if (error.warning.thresholdBytes !== smallArchiveBytes || error.warning.byteLength > tracktionWebPlaybackArchiveBytes) return null;
	}
	// A leased scratch file can be read by the worker as a Blob without transferring a project-sized buffer.
	const { createTemporaryFileSink } = await import('../common/editor/storage/temporary-export-sink.ts');
	const sink = await createTemporaryFileSink('tracktion-project.sscape', {
		temporaryExportClosed: 'The temporary export sink is closed.',
		largeStemsStorageRequired: 'Large exports require file storage.',
		stemArchiveClosed: 'The archive is closed.',
	});
	let sealed = false;
	try {
		await exportScapeProject(project, store, { signal, createWritable(maximum: number) {
			if (maximum > tracktionWebPlaybackArchiveBytes) throw new TracktionWebPlaybackCapacityError();
			return new WritableStream<Uint8Array>({ write: (chunk) => sink.write(chunk) });
		} });
		const archive = await sink.close(SCAPE_MIME_TYPE);
		sealed = true;
		signal?.throwIfAborted();
		return await consume(archive);
	} catch (error) {
		if (error instanceof TracktionWebPlaybackCapacityError
			|| (error instanceof DOMException && error.name === 'QuotaExceededError')) return null;
		throw error;
	} finally {
		if (sealed) await sink.remove();
		else await sink.abort();
	}
}
