/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';

import type { ScapeProjectInput } from '../src/common/editor/scape-project-input.ts';
import type { TracktionEditProjection } from '../src/soundscaper/tracktion-edit-projection.ts';
import { readTracktionLegacyProject } from './tracktion-project-files.ts';

export function isTracktionLegacyProject(path: string): boolean {
	return /\.(?:sscape|scape)$/iu.test(path);
}

export async function createTracktionLegacyCopy(path: string, parentPath: string, signal: AbortSignal): Promise<string> {
	if (!isAbsolute(path) || !isAbsolute(parentPath) || !isTracktionLegacyProject(path)) {
		throw new TypeError('Select a Soundscaper archive and a folder for its Tracktion copy.');
	}
	const parent = await realpath(parentPath);
	const name = Array.from(basename(path, extname(path))).slice(0, 48).join('').trim().replace(/\.+$/u, '');
	const directory = await createCopyDirectory(parent, name ? `${name} (Tracktion)` : 'Soundscaper project (Tracktion)');
	try {
		await readTracktionLegacyProject(path, (source) => stageTracktionLegacyDirectory(directory, source, signal));
		return directory;
	} catch (error) {
		await rm(directory, { recursive: true, force: true });
		throw error;
	}
}

export async function stageTracktionLegacyDirectory(
	directory: string, source: ScapeProjectInput, signal: AbortSignal, maximumBytes?: number, projection?: TracktionEditProjection,
	pcm = false,
) {
	await mkdir(join(directory, 'media'), { recursive: true, mode: 0o700 });
	const output = {
		async writeFile(relativePath: string, write: (append: (bytes: Uint8Array) => Promise<void>) => Promise<void>) {
			signal.throwIfAborted();
			const file = await open(join(directory, relativePath), 'wx', 0o600);
			try { await write((bytes) => file.writeFile(bytes, { signal })); }
			finally { await file.close(); }
		},
	};
	if (pcm) {
		if (source instanceof Blob || !projection?.timelineOnly || projection.renderNativePlugins) {
			throw new TypeError('Tracktion PCM upload requires a detached playback project.');
		}
		const { stageTracktionPlaybackPcm } = await import('../src/soundscaper/tracktion-playback-pcm.ts');
		return await stageTracktionPlaybackPcm(source, output, signal, projection);
	}
	const { stageLegacyTracktionArchive } = await import('../src/soundscaper/tracktion-legacy-archive.ts');
	return await stageLegacyTracktionArchive(source, output, signal, maximumBytes, projection);
}

async function createCopyDirectory(parent: string, name: string): Promise<string> {
	const directory = join(parent, name);
	try { await mkdir(directory, { mode: 0o700 }); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		return await mkdtemp(join(parent, `${name} `));
	}
	return directory;
}
