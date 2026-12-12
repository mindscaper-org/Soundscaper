/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDesktopMacroFileBatchBinding } from '../src/soundscaper/desktop-macro-file-batch.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import type { createSoundscaperMacroFileSession } from '../src/soundscaper/macro-file-session.ts';

type BindingParent = Parameters<typeof createDesktopMacroFileBatchBinding>[0];
type SessionOptions = Parameters<typeof createSoundscaperMacroFileSession>[1];
type SessionController = ReturnType<NonNullable<SessionOptions['createController']>>;
type SavedMacro = SessionOptions['savedMacros'][number];

void test('a desktop macro batch keeps the saved macros it started with across every input', async () => {
	const project = createSoundscaperProject({ id: 'temporary-macro-audio',
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: 16 }],
		sources: [{ id: 'source', sampleRate: 48_000, frameCount: 16, channelCount: 1 }] });
	const saved = { id: 'level', name: 'Persistent gain', effects: [{ type: 'audacity-amplify', gainDb: 2 }] };
	let libraryReads = 0;
	const readings: unknown[] = [];
	const parent = { actions: { macros: { library: { list() { libraryReads += 1; return [saved]; } } } } } as unknown as BindingParent;
	const fileService = {
		isDesktop: true,
		withReadDescriptors: (_descriptors: unknown, _options: unknown, consume: (files: readonly File[]) => Promise<void>) => consume([]),
		prepareBatchSaveTarget: (_batch: string, index: number) => ({ id: String(index), name: 'Result.wav' }),
		releaseSaveTarget() {},
	} as unknown as SessionOptions['fileService'];
	const createController = () => {
		const macros = new Map<string, SavedMacro>();
		return {
			ready: Promise.resolve(), project, dispose() {},
			actions: {
				project: { importFiles() {} }, timeline: { selectTrack() {}, setSelection() {} },
				macros: {
					cancel() {}, library: { save(macro: SavedMacro) { macros.set(macro.name, macro); } },
					runScript({ source }: { source: string }) {
						assert.equal(source, "await sound.macro.runSaved('Persistent gain');");
						readings.push(macros.get('Persistent gain')?.effects[0]?.gainDb);
					},
				},
				export: { cancel() {}, start() { return { completed: true }; } },
			},
		} as unknown as SessionController;
	};
	const options = { fileService, createController };
	const binding = createDesktopMacroFileBatchBinding(parent, options);
	assert.ok(binding);
	const request = {
		macro: { kind: 'script', name: 'Batch level', source: "await sound.macro.runSaved('Persistent gain');" },
		items: ['one.wav', 'two.wav'].map((name, index) => ({ input: { id: String(index), name }, target: { batchId: 'batch', index, name } })),
		format: 'wav', signal: new AbortController().signal,
	} as const;
	const first = await binding.applyToFiles({ ...request, onProgress(rows, _total, current) {
		if (rows.length === 1 && current === null) saved.effects[0]!.gainDb = 8;
	} });
	assert.deepEqual(first.map(row => row.status), ['completed', 'completed']);
	const second = await binding.applyToFiles({ ...request, items: request.items.slice(0, 1) });
	assert.deepEqual(second.map(row => row.status), ['completed']);
	assert.deepEqual(readings, [2, 2, 8]);
	assert.equal(libraryReads, 2);
});
