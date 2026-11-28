/* SPDX-License-Identifier: AGPL-3.0-only */

import { mkdir, mkdtemp, open, realpath, rm } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';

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
		const { stageLegacyTracktionArchive } = await import('../src/soundscaper/tracktion-legacy-archive.ts');
		await mkdir(join(directory, 'media'), { mode: 0o700 });
		await readTracktionLegacyProject(path, async (source) => {
			await stageLegacyTracktionArchive(source, {
				async writeFile(relativePath, write) {
					signal.throwIfAborted();
					const file = await open(join(directory, relativePath), 'wx', 0o600);
					try { await write((bytes) => file.writeFile(bytes, { signal })); }
					finally { await file.close(); }
				},
			}, signal);
		});
		return directory;
	} catch (error) {
		await rm(directory, { recursive: true, force: true });
		throw error;
	}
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
