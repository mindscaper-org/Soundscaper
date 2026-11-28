/* SPDX-License-Identifier: AGPL-3.0-only */

import { requireTracktionWebUpload } from '../../../src/soundscaper/tracktion-web-upload.ts';
import { isTracktionCutPreviewTrack } from '../../../src/soundscaper/tracktion-snapshot-render-contract.ts';
import type { TracktionVirtualFilesystem, WorkingProject } from './tracktion-project-store.ts';

interface FileStream { readonly fd: number }

export interface TracktionLegacyFilesystem extends TracktionVirtualFilesystem {
	open(path: string, flags: string, mode: number): FileStream;
	write(file: FileStream, data: Uint8Array, offset: number, length: number): number;
	close(file: FileStream): void;
}

const maximumExpandedBytes = 64 * 1024 * 1024;

export async function stageWebLegacyTracktionProject(
	fs: TracktionLegacyFilesystem, project: WorkingProject, input: ArrayBuffer | undefined, previewTrackId?: unknown,
): Promise<void> {
	if (!(input instanceof ArrayBuffer)) throw new Error('The Soundscaper import did not contain a file');
	if (previewTrackId !== undefined && !isTracktionCutPreviewTrack(previewTrackId)) {
		throw new Error('The Tracktion cut preview track is invalid.');
	}
	requireTracktionWebUpload(input.byteLength, 'Scape');
	const url = new URL('tracktion-legacy-archive.js', globalThis.location.href);
	const { stageLegacyTracktionArchive } = await import(url.href) as typeof import('../../../src/soundscaper/tracktion-legacy-archive.ts');
	const directory = `/projects/${project.directory}`;
	fs.mkdirTree(`${directory}/media`);
	let remaining = maximumExpandedBytes;
	await stageLegacyTracktionArchive(new Blob([input]), {
		async writeFile(relativePath, write) {
			const stream = fs.open(`${directory}/${relativePath}`, 'w', 0o600);
			try {
				await write(async (bytes) => {
					if (bytes.length > remaining) throw new Error('The converted project exceeds the 64 MiB browser archive limit.');
					remaining -= bytes.length;
					if (fs.write(stream, bytes, 0, bytes.length) !== bytes.length) throw new Error('Could not write the converted project.');
				});
			} finally { fs.close(stream); }
		},
	}, undefined, maximumExpandedBytes, previewTrackId);
}
