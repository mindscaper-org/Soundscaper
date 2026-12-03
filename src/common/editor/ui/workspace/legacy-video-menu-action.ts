/* SPDX-License-Identifier: AGPL-3.0-only */

import { LEGACY_VIDEO_EXTENSIONS } from '../../wmv/legacy-video-format.ts';
import { editorProjectEditSessionKey } from '../project-edit-session-key.ts';

export interface LegacyVideoImportController {
	getSnapshot(): Readonly<{ project?: Readonly<{ id?: unknown }> | null }>;
	subscribe(listener: () => void): () => void;
}

export interface LegacyVideoImportMenuDependencies {
	controller: LegacyVideoImportController;
	importFiles(files: readonly File[], options: { destination: 'timeline'; signal: AbortSignal }): unknown;
	run(action: () => Promise<void>): unknown;
}

const activePickers = new WeakMap<LegacyVideoImportController, AbortController>();

export function chooseWorkspaceLegacyVideo({ controller, importFiles, run }: LegacyVideoImportMenuDependencies, pictureOnly: boolean): void {
	activePickers.get(controller)?.abort();
	const pending = new AbortController();
	activePickers.set(controller, pending);
	const session = () => editorProjectEditSessionKey(controller, controller.getSnapshot().project?.id);
	const originalSession = session();
	const unsubscribe = controller.subscribe(() => {
		if (session() !== originalSession) pending.abort();
	});
	const picker = document.createElement('input');
	picker.type = 'file';
	picker.accept = LEGACY_VIDEO_EXTENSIONS.map(extension => `.${extension}`).join(',');
	picker.hidden = true;
	picker.dataset.legacyVideoImport = '';
	document.body.append(picker);
	pending.signal.addEventListener('abort', () => {
		unsubscribe();
		picker.remove();
		if (activePickers.get(controller) === pending) activePickers.delete(controller);
	}, { once: true });
	picker.addEventListener('cancel', () => pending.abort(), { signal: pending.signal, once: true });
	picker.addEventListener('change', () => {
		const file = picker.files?.[0];
		picker.remove();
		if (!file) { pending.abort(); return; }
		run(async () => {
			try {
				const { createLegacyVideoEditingFile } = await import('../../wmv/legacy-video-import.ts');
				const editingCopy = await createLegacyVideoEditingFile(file, pending.signal, pictureOnly);
				pending.signal.throwIfAborted();
				await importFiles([editingCopy], { destination: 'timeline', signal: pending.signal });
			} finally { pending.abort(); }
		});
	}, { signal: pending.signal, once: true });
	try { picker.click(); }
	catch (error) { pending.abort(); throw error; }
}
