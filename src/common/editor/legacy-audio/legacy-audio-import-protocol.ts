/* SPDX-License-Identifier: AGPL-3.0-only */
import type { LegacyAudioImportFormat } from './legacy-audio-profile.ts';

export type LegacyAudioImportRequest = { type: 'open'; input: Blob | ArrayBuffer; format: LegacyAudioImportFormat } | { type: 'read' };
