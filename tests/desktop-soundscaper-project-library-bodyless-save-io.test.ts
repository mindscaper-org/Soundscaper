/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import filesystem, { mkdtemp, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

test('ordinary Desktop Saves check the staging directories only for actual document staging', { timeout: 15_000 }, async context => {
	const appDataPath = await mkdtemp(join(tmpdir(), 'soundscaper-bodyless-save-io-'));
	context.after(() => rm(appDataPath, { recursive: true, force: true }));
	const handshake = createSoundscaperDesktopProjectLibraryHandshake();
	const { libraryRoot, projectsRoot, managedMediaRoot } = createSoundscaperDesktopProjectLibraryPaths(appDataPath);
	const stageRoot = join(libraryRoot, 'stage');
	const main = await SoundscaperDesktopProjectLibraryMain.start({
		appDataPath, handshake, onLeaseLost: () => undefined, testControl: null,
		owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-bodyless-save' },
	});
	try {
		const source = createAudioSource({ id: 'field-recording', frameCount: 48_000, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'field-clip', sourceId: source.id, durationFrames: source.frameCount });
		const track = createAudioTrack({ id: 'audio-track', clipIds: [clip.id] });
		const project = createSoundscaperProject({ id: 'plain-audio-save', title: 'Field recordings', sources: [source], tracks: [track], clips: [clip] });
		const session = main.openSession(handshake);
		let metadataRevision = 0;
		let expectedProject: { projectRevision: number; projectSha256: string } | null = null;
		let admitting = false;
		const save = async (revision: number) => {
			const publicationId = (revision + 1).toString(16).padStart(48, '0');
			const document = { ...project, revision, title: `音形 ${String(revision)}` };
			admitting = true;
			try {
				assert.deepEqual((await session.beginPublication({ publicationId, expectedMetadataRevision: metadataRevision,
					expectedProject, project: document, bodies: [] })).requiredBodyIndexes, []);
			} finally { admitting = false; }
			const saved = await session.finishPublication({ publicationId });
			metadataRevision = saved.metadataRevision;
			expectedProject = { projectRevision: saved.project.projectRevision, projectSha256: saved.project.sha256 };
			assert.equal(saved.document, JSON.stringify(document));
			assert.equal(await readFile(join(projectsRoot, saved.project.metadataFile), 'utf8'), saved.document);
			return saved;
		};
		await save(0);
		const watched = new Map<string, number>([[libraryRoot, 0], [projectsRoot, 0], [managedMediaRoot, 0], [stageRoot, 0]]);
		const lstat = filesystem.lstat;
		const probe = context.mock.method(filesystem, 'lstat', (...args: Parameters<typeof lstat>) => {
			const path = String(args[0]);
			const count = watched.get(path);
			if (admitting && count !== undefined) watched.set(path, count + 1);
			return lstat(...args);
		});
		syncBuiltinESMExports();
		try {
			let latest = await save(1);
			for (let revision = 2; revision <= 8; revision++) latest = await save(revision);
			assert.deepEqual(await main.openSession(handshake).readProjectBundle(project.id), latest);
		} finally {
			probe.mock.restore();
			syncBuiltinESMExports();
		}
		const counts = [...watched.values()];
		context.diagnostic(`Directory observations across eight audio-project Saves: ${String(counts.reduce((sum, count) => sum + count, 0))}`);
		assert.deepEqual(counts, [8, 8, 8, 16]);
	} finally { await main.close(); }
});
