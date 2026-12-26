/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioEditorFileService } from '../common/editor/file-service.js';
import { raceAbortableRead } from '../common/foundation/abort-race.ts';
import { bundledCatalogForLocale } from '../common/i18n/runtime.js';
import {
	macroFileBatchOutputName, runMacroFileBatch,
	type MacroFileBatchFormat, type MacroFileBatchRow,
} from '../common/editor/controller/effects/macro-file-batch-service.ts';
import { createSoundscaperMacroFileSession } from './macro-file-session.ts';

interface HeadlessMacroBridge {
	claim(): Promise<{ name: string; source: string; format: MacroFileBatchFormat }>;
	onCancel(listener: () => void): () => void;
	row(row: (MacroFileBatchRow & { output?: string }) | { name: string; status: 'started' }): void;
	finish(result: { ok: boolean; error?: string }): void;
}

interface BatchDirectory {
	readonly id: string;
	readonly files: readonly string[];
}

function outputDirectory(value: unknown): BatchDirectory {
	if (!value || typeof value !== 'object') throw new Error('The output directory is unavailable.');
	const { id, files } = value as { id?: unknown; files?: unknown };
	if (typeof id !== 'string' || !Array.isArray(files) || !files.every(file => typeof file === 'string')) {
		throw new Error('The output directory is unavailable.');
	}
	return { id, files };
}

/** The trusted desktop renderer runs the ordinary batch without mounting the editor UI. */
export async function runHeadlessMacroBatch(bridge: HeadlessMacroBridge): Promise<void> {
	const fileService = createAudioEditorFileService();
	const cancellation = new AbortController();
	const { signal } = cancellation;
	const unsubscribe = bridge.onCancel(() => cancellation.abort());
	try {
		const { name, source, format } = await raceAbortableRead(() => bridge.claim(), signal, 'immediate');
		signal.throwIfAborted();
		const inputs = await fileService.chooseFiles({ purpose: 'audio', multiple: true });
		let folderId: string | undefined;
		let success = false;
		try {
			signal.throwIfAborted();
			if (!inputs.length) throw new Error('No input audio files were admitted.');
			folderId = outputDirectory(await fileService.chooseBatchSaveDirectory()).id;
			signal.throwIfAborted();
			const names = inputs.map(input => macroFileBatchOutputName(input.name, format));
			const plan = await fileService.planBatchSaveOutputs(folderId, names);
			signal.throwIfAborted();
			const planned = outputDirectory(plan);
			if (planned.id !== folderId || planned.files.length !== inputs.length) throw new Error('The output plan changed.');
			let reported = 0;
			const report = (rows: readonly MacroFileBatchRow[], _total?: number, current?: string | null): void => {
				for (const row of rows.slice(reported)) {
					bridge.row({ ...row, ...(row.status === 'completed' ? { output: planned.files[reported] } : {}) });
					reported += 1;
				}
				if (current) bridge.row({ name: current, status: 'started' });
			};
			const copy = bundledCatalogForLocale();
			const rows = await runMacroFileBatch({ createSession: (input, sessionSignal) => createSoundscaperMacroFileSession(input, {
				locale: 'en', copy, fileService, savedMacros: [], signal: sessionSignal,
			}) }, {
				macro: { kind: 'script', name, source }, format, signal,
				items: inputs.map((input, index) => ({ input, targets: [{ batchId: planned.id, index, name: planned.files[index]! }] })),
				resolveAudioInput: async () => { throw new Error('Reference audio selection requires the interactive Apply to files command.'); },
				onProgress: report,
			});
			report(rows);
			success = rows.every(row => row.status === 'completed' && row.cleanupMessage === undefined);
		} finally {
			await Promise.allSettled([
				...inputs.map(input => Promise.resolve().then(() => fileService.releaseRead(input.id))),
				Promise.resolve().then(() => folderId && fileService.releaseBatchSaveDirectory(folderId)),
			]);
		}
		bridge.finish({ ok: success });
	} finally {
		unsubscribe();
	}
}
