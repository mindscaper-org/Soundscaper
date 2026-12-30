/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixtureSha256 } from './helpers/fixture-sha256.ts';
import { appendFile, readFile, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createSoundscaperDesktopProjectLibraryHandshake, createSoundscaperDesktopProjectLibraryPaths } from '../desktop/soundscaper-project-library-contract.ts';
import { SOUNDSCAPER_DESKTOP_PROJECT_LIBRARY_MAIN_CHANNELS as CHANNELS } from '../desktop/soundscaper-project-library-main-channels.ts';
import { SoundscaperDesktopProjectLibraryMain } from '../desktop/soundscaper-project-library-main.ts';
import { freezeRelativeFileForSoundscaperDesktopLibraryBinding } from '../desktop/soundscaper-project-library-media-binding.ts';
import { createSoundscaperDesktopProjectLibraryTransferBodies } from '../desktop/soundscaper-project-library-transfer-contract.ts';
import { offerProjectOpenRecovery, type ProjectOpenRecoveryRuntime } from '../src/common/editor/controller/document/project-open-recovery.ts';
import { createStoredProjectOpenActions, type StoredProjectOpenRuntime } from '../src/common/editor/controller/document/stored-project-open-actions.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { hasSoundscaperProjectOpenRecovery } from '../src/soundscaper/editor-project-recovery-binding.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';
import { allocateTestTempDirectory } from './helpers/test-temp-directory.ts';

const REVISION_MISMATCH = 'Soundscaper desktop baseline current project revision is missing or inconsistent';
const IMMUTABLE_FILE_MISSING = 'Soundscaper desktop baseline immutable file is missing';
const PCM = Float32Array.of(0.125, -0.5, 0.75, -0);

for (const failure of ['revision-row-size', 'immutable-file-size', 'immutable-file-missing', 'immutable-body-missing',
	'unrelated-file-missing', 'closed-session'] as const) {
	void test(`native open handles ${failure} with the appropriate recovery notice`, async context => {
		const root = await allocateTestTempDirectory('soundscaper-open-recovery-');
		const paths = createSoundscaperDesktopProjectLibraryPaths(root);
		const handshake = createSoundscaperDesktopProjectLibraryHandshake();
		const main = await SoundscaperDesktopProjectLibraryMain.start({ appDataPath: root, handshake,
			owner: { product: 'soundscaper', processId: process.pid, instanceId: 'native-open-recovery' }, onLeaseLost() {}, testControl: null,
		}).catch(async (error: unknown) => { await rm(root, { recursive: true, force: true }); throw error; });
		const shadow = createSoundscaperEphemeralProjectStore();
		context.after(async () => {
			try { await main.close(); } finally {
				try { await shadow.close(); } finally { await rm(root, { recursive: true, force: true }); }
			}
		});
		const session = main.openSession(handshake);
		const source = createAudioSource({ id: 'saved-voice', frameCount: PCM.length, sampleRate: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'voice-clip', sourceId: source.id, durationFrames: PCM.length });
		const track = createAudioTrack({ id: 'voice-track', clipIds: [clip.id] });
		const bytes = Buffer.alloc(4 + 4 * PCM.length);
		bytes.writeUInt32LE(PCM.length);
		PCM.forEach((value, index) => bytes.writeFloatLE(value, 4 + 4 * index));
		const digest = fixtureSha256(bytes);
		const frozen = createAudioSource({ ...source, id: 'frozen-voice', storageKey: 'saved-freeze-body', chunkFrames: PCM.length, contentSha256: digest });
		const inactiveTracks = failure === 'unrelated-file-missing'
			? createFixtureArray(96, (index) => createAudioTrack({ id: `inactive-${index}`, clipIds: [] })) : [];
		const original = createSoundscaperProject({ id: 'native-open-recovery', title: 'Saved programme',
			sources: [source, frozen], clips: [clip], tracks: [{ ...track, audioFreeze: {
				schemaVersion: 1, capturePosition: 'post-insert-pre-strip', derivedSourceId: frozen.id, renderStartFrame: 0,
				renderFrameCount: PCM.length, inputDigestSha256: digest, rackDigestSha256: digest, automationDigestSha256: digest,
				freshnessDigestSha256: digest,
			} }, ...inactiveTracks],
		});
		for (const media of [source, frozen]) {
			await shadow.writeAudioBuffer(media.storageKey, {
				sampleRate: media.sampleRate, numberOfChannels: 1, length: PCM.length, getChannelData: () => PCM,
			}, media);
		}
		const publicationId = 'c'.repeat(48);
		const bodies = createSoundscaperDesktopProjectLibraryTransferBodies(original, createHash('sha256').update(JSON.stringify(original)).digest('hex'));
		await session.beginPublication({ publicationId, expectedMetadataRevision: 0, expectedProject: null, project: original, bodies });
		await session.writePublicationChunk({ publicationId, bodyIndex: 0, offset: 0, bytes });
		const published = await session.finishPublication({ publicationId });
		assert.deepEqual(await session.readProjectBundle(original.id), published);
		const projectFile = join(paths.libraryRoot, 'projects', published.project.metadataFile);
		const body = published.bodies[0];
		assert.ok(body);
		const readBody = () => session.readBodyChunk({ projectId: original.id, metadataRevision: published.metadataRevision,
			projectRevision: published.project.projectRevision, projectSha256: published.project.sha256, body, offset: 0, length: bytes.length,
		});
		assert.deepEqual(await readBody(), Uint8Array.from(bytes));
		let candidateReads = 0;
		let candidateProjectReads = 0;
		const store = {
			readProjectRecoveryCandidates: (projectId: string) => {
				candidateReads += 1;
				return Promise.resolve(main.readProjectRecoveryCandidates(projectId).map(candidate => ({
					...candidate,
					get project() { candidateProjectReads += 1; return candidate.project; },
				})));
			},
			getSourceMetadata: shadow.getSourceMetadata.bind(shadow), readSourceChunks: shadow.readSourceChunks.bind(shadow),
		};
		const runtime: ProjectOpenRecoveryRuntime = { state: {},
			onProjectOpenFailure: (projectId, error) => hasSoundscaperProjectOpenRecovery(store, projectId, error),
		};
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, new Error('Unrelated failure with fully present media.')), false);
		assert.equal(candidateReads, 1);
		assert.equal(candidateProjectReads, 1, 'one native current snapshot admission is sufficient before reading media');
		if (failure === 'unrelated-file-missing') {
			const originalBytes = await readFile(projectFile);
			const missing = await readFile(join(root, 'unrelated-app-settings.json')).then(
				() => assert.fail('The unrelated file must be absent.'), (error: unknown) => error,
			);
			assert.ok(missing instanceof Error && 'code' in missing && missing.code === 'ENOENT');
			const wrapped = new Error(`Error invoking remote method '${CHANNELS.readProjectBundle}': ${String(missing)}`);
			for (const openError of [missing, wrapped]) {
				const actionRuntime: StoredProjectOpenRuntime<typeof original> = { ...runtime, copy: { projectNotFound: 'Project not found.' },
					state: { ...runtime.state, recentProjectIds: [], projects: [] },
					store: { loadProject: async (id: string) => {
						const reopened = await session.readProjectBundle(id);
						assert.deepEqual(reopened, published);
						return original;
					} },
					sessionTab: () => null, switchProject: () => assert.fail('There is no already open tab.'),
					openProject: () => { throw openError; },
				};
				await assert.rejects(createStoredProjectOpenActions(actionRuntime).openById(original.id), (error: unknown) => error === openError);
				assert.equal(actionRuntime.state.projectRecovery, undefined);
			}
			assert.deepEqual(await session.readProjectBundle(original.id), published);
			assert.deepEqual(await readFile(projectFile), originalBytes);
			assert.deepEqual(await readBody(), Uint8Array.from(bytes));
			const reopenedPcm: number[] = [];
			for await (const chunk of shadow.readSourceChunks(source.id)) reopenedPcm.push(...chunk.channels[0]!);
			assert.deepEqual(reopenedPcm, [...PCM]);
			return;
		}
		if (failure === 'revision-row-size') {
			using database = new DatabaseSync(paths.databasePath);
			const update = database.prepare('UPDATE project_revisions SET byte_length = byte_length + 1 WHERE project_id = ? AND project_revision = ?');
			assert.equal(update.run(original.id, published.project.projectRevision).changes, 1);
		} else if (failure === 'immutable-file-size') {
			await appendFile(projectFile, ' ');
		} else if (failure === 'immutable-file-missing') {
			await unlink(projectFile);
		} else if (failure === 'immutable-body-missing') {
			await unlink(join(paths.managedMediaRoot, freezeRelativeFileForSoundscaperDesktopLibraryBinding(body.bindingId)));
			assert.deepEqual(await session.readProjectBundle(original.id), published);
		} else {
			await session.close();
		}
		const result = failure === 'immutable-body-missing' ? readBody() : session.readProjectBundle(original.id);
		const error = await result.then(() => assert.fail('Ordinary native reopen accepted a corrupt project.'), (error: unknown) => error);
		assert.ok(error instanceof Error);
		if (failure === 'revision-row-size') assert.equal(error.message, REVISION_MISMATCH);
		else if (failure === 'immutable-file-missing' || failure === 'immutable-body-missing') assert.equal(error.message, IMMUTABLE_FILE_MISSING);
		else assert.match(error.message, failure === 'immutable-file-size' ? /immutable file byte length changed/u : /main session is closed/u);
		assert.deepEqual(main.readProjectRecoveryCandidates(original.id).map(({ kind, project }) => [kind, project]), [['current', original]]);
		const beforeNotice = candidateProjectReads;
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, error), failure !== 'closed-session');
		if (failure === 'closed-session') {
			assert.equal(runtime.state.projectRecovery, undefined);
			return;
		}
		assert.equal(candidateProjectReads, beforeNotice, 'the native failure already establishes recovery evidence');
		assert.deepEqual(runtime.state.projectRecovery, { projectId: original.id, message: error.message, requestId: 1 });
		if (failure === 'immutable-file-size') return;

		const channel = failure === 'immutable-body-missing' ? CHANNELS.readBodyChunk : CHANNELS.readProjectBundle;
		const wrapped = new Error(`Error invoking remote method '${channel}': ${String(error)}`);
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, wrapped), true);
		assert.equal(candidateProjectReads, beforeNotice, 'the matching transport reply also establishes recovery evidence');
		assert.deepEqual(runtime.state.projectRecovery, { projectId: original.id, message: wrapped.message, requestId: 2 });
		const denied = new DOMException(error.message, 'NotAllowedError');
		const beforeDenied = candidateReads;
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, denied), false);
		assert.equal(candidateReads, beforeDenied);
		assert.equal(await offerProjectOpenRecovery(runtime, 'unavailable-project', error), false);
		const transport = new Error(`Error invoking remote method '${CHANNELS.beginPublication}': ${String(error)}`);
		assert.equal(await offerProjectOpenRecovery(runtime, original.id, transport), false);
		assert.equal(runtime.state.projectRecovery?.requestId, 2);
	});
}
