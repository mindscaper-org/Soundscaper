/* SPDX-License-Identifier: AGPL-3.0-only */

import type { RexFormat } from './rex-container.ts';

export const REX_LOOP_EXTENSION = 'soundscaper.rex-loop';

export interface RexLoopMetadata {
	readonly format: RexFormat;
	readonly tempoBpm: number;
	readonly previewTempoBpm: number;
	readonly sliceFrames: readonly number[];
}
