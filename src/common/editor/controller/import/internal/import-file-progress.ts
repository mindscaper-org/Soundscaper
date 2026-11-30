/* SPDX-License-Identifier: AGPL-3.0-only */

import { OPERATION_STATUS_COPY_BY_LOCALE } from '../../../../i18n/operation-status-copy.js';
import type { EditorTaskProgressHandle } from '../../shared/task-progress.ts';

/** Allocate an equal share of the remaining batch progress to each file. */
export function setImportFileProgress(
	task: EditorTaskProgressHandle | null, label: string, index: number, total: number, batchStart = 0,
): void {
	const fileSpan = (1 - batchStart) / total;
	task?.setPhase(label, {
		start: batchStart + index * fileSpan,
		end: index + 1 === total ? 1 : batchStart + (index + 1) * fileSpan,
		value: 0,
		detail: {
			key: 'importingFile',
			fallback: OPERATION_STATUS_COPY_BY_LOCALE.en.importingFile,
			parameters: { current: index + 1, total },
		},
	}, { key: 'importing' });
}
