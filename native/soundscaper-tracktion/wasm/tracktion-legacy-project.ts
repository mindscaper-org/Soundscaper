/* SPDX-License-Identifier: AGPL-3.0-only */

import { requireTracktionWebUpload } from '../../../src/soundscaper/tracktion-web-upload.ts';
import { readTracktionEditProjection } from '../../../src/soundscaper/tracktion-edit-projection.ts';
import type { PlaybackPcmVirtualFiles } from '../../../src/soundscaper/tracktion-playback-pcm.ts';
import {
	TRACKTION_PLAYBACK_PCM_MIME, tracktionWebPlaybackArchiveBytes, tracktionWebPlaybackMediaBytes, TracktionWebPlaybackCapacityError,
} from '../../../src/soundscaper/tracktion-web-playback-capacity.ts';
import type { TracktionVirtualFilesystem, WorkingProject } from './tracktion-project-store.ts';

interface FileStream { readonly fd: number }

export interface TracktionLegacyFilesystem extends TracktionVirtualFilesystem {
	open(path: string, flags: string, mode: number): FileStream;
	ftruncate(fd: number, length: number): void;
	write(file: FileStream, data: Uint8Array, offset: number, length: number): number;
	close(file: FileStream): void;
}

const maximumExpandedBytes = 64 * 1024 * 1024;

export async function stageWebLegacyTracktionProject(
	fs: TracktionLegacyFilesystem, project: WorkingProject, input: ArrayBuffer | Blob | undefined, options: unknown, signal?: AbortSignal,
	virtualMedia?: PlaybackPcmVirtualFiles,
): Promise<void> {
	const playback = signal !== undefined;
	const archive = playback ? requirePlaybackBlob(input) : requireLegacyArchive(input);
	const projection = readTracktionEditProjection(options);
	const url = new URL('tracktion-legacy-archive.js', globalThis.location.href);
	const { stageLegacyTracktionArchive, stageTracktionPlaybackPcm } = await import(url.href) as typeof import('../../../src/soundscaper/tracktion-legacy-archive.ts');
	const directory = `/projects/${project.directory}`;
	fs.mkdirTree(`${directory}/media`);
	let remaining = playback ? tracktionWebPlaybackMediaBytes : maximumExpandedBytes;
	const output = {
		async writeFile(relativePath: string, write: (append: (bytes: Uint8Array) => Promise<void>) => Promise<void>, byteLength: number) {
			if (byteLength > remaining) {
				if (playback) throw new TracktionWebPlaybackCapacityError();
				throw new Error('The converted project exceeds the 64 MiB browser archive limit.');
			}
			remaining -= byteLength;
			const stream = fs.open(`${directory}/${relativePath}`, 'w', 0o600);
			let written = 0;
			try {
				// Reserve the exact size so growing a large WasmFS file does not repeatedly copy its previous allocation.
				if (playback) fs.ftruncate(stream.fd, byteLength);
				await write(async (bytes) => {
					signal?.throwIfAborted();
					if (bytes.length > byteLength - written || fs.write(stream, bytes, 0, bytes.length) !== bytes.length) {
						throw new Error('Could not write the converted project.');
					}
					written += bytes.length;
				});
				if (written !== byteLength) throw new Error('The converted project file ended early.');
			} finally { fs.close(stream); }
		},
	};
	if (signal && archive.type === TRACKTION_PLAYBACK_PCM_MIME) {
		await stageTracktionPlaybackPcm(archive, output, signal, { ...projection, timelineOnly: true }, virtualMedia);
	} else {
		if (virtualMedia) throw new TypeError('Tracktion PCM sources require a detached Edit.');
		await stageLegacyTracktionArchive(archive, output, signal, playback ? tracktionWebPlaybackArchiveBytes : maximumExpandedBytes, projection);
	}
}

function requirePlaybackBlob(input: unknown): Blob {
	if (!(input instanceof Blob) || !input.size) throw new Error('The Soundscaper playback request did not contain a file.');
	if (input.size > tracktionWebPlaybackArchiveBytes) throw new TracktionWebPlaybackCapacityError();
	return input;
}

function requireLegacyArchive(input: unknown): Blob {
	if (!(input instanceof ArrayBuffer)) throw new Error('The Soundscaper import did not contain a file');
	requireTracktionWebUpload(input.byteLength, 'Scape');
	return new Blob([input]);
}
