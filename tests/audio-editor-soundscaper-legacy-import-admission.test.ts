/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';
import { createSoundscaperProjectRuntimeSelection } from '../src/soundscaper/editor-project-runtime-selection.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import { COPY, createAudioEditorController, createMemoryEngine, createProjectStore } from './helpers/audio-editor-controller-harness.js';
import { createMemoryFfmpeg } from './helpers/audio-editor-controller-fixtures.js';
import { legacyAupFiles } from './helpers/more200-legacy-aup-file.ts';

type Options = NonNullable<Parameters<typeof createAudioEditorController>[1]>;

void test('legacy Audacity File Import builds independent project data without cloning the whole decoded document', async context => {
	const runtime = createSoundscaperProjectRuntimeSelection();
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: context.name });
	const decoder: { project?: unknown; fullCopies: number } = { fullCopies: 0 };
	const controller = createAudioEditorController(null, { headless: true, locale: 'en', copy: COPY, store,
		adaptAudacityProject(value, options) {
			decoder.project = value;
			const clone = globalThis.structuredClone;
			const measured = context.mock.method(globalThis, 'structuredClone', <Value>(input: Value, cloneOptions?: Parameters<typeof clone>[1]) => {
				if (input === value) ++decoder.fullCopies;
				return clone(input, cloneOptions);
			});
			try { return importSoundscaperAudacityProject(value, options); } finally { measured.mock.restore(); }
		}, projectRuntime: runtime, sessionController: runtime.createSessionController(),
		engine: createMemoryEngine() as unknown as Options['engine'], ffmpeg: createMemoryFfmpeg() as unknown as Options['ffmpeg'],
	});
	context.after(async () => { await controller.dispose(); });
	await controller.ready;
	const { projectFile, dataFile } = legacyAupFiles('utf-8');
	await controller.actions.project.importFiles([projectFile, dataFile]);
	const project: unknown = controller.project;
	assert.ok(validateSoundscaperProject(project));
	assert.ok(validateAudioEditorProjectV17(decoder.project));
	assert.equal(decoder.fullCopies, 0);
	assert.notEqual(project.tracks[0], decoder.project.tracks[0]);
	assert.notEqual(project.clips[0], decoder.project.clips[0]);
	assert.notEqual(project.sources[0], decoder.project.sources[0]);
	Object.assign(decoder.project.tracks[0]!, { name: 'Caller changed decoded track' });
	assert.notEqual(project.tracks[0]?.name, decoder.project.tracks[0]?.name);
	assert.equal(project.timelineAnnotations[0]?.name, 'Repère 日本語 🎵');
	const source = project.sources[0];
	assert.ok(source);
	const chunk = await store.readSourceChunk(source.storageKey, 0);
	assert.equal(chunk?.frames, 4800);
	assert.equal(chunk?.channels[0]?.[0], 0.25);
	assert.equal(chunk?.channels[0]?.[4799], -0.25);
});
