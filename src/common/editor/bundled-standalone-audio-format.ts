/* SPDX-License-Identifier: AGPL-3.0-only */

import { isLegacyAudioFileFormat, type LegacyAudioFileFormat } from './legacy-audio/legacy-audio-export.ts';

/** Standalone exports that use the shared renderer worker on every platform. */
export function isBundledStandaloneAudioFormat(format: string): format is LegacyAudioFileFormat | 'musepack' {
	return format === 'musepack' || isLegacyAudioFileFormat(format);
}
