/* SPDX-License-Identifier: AGPL-3.0-only */
import type { LegacyAudioImportFormat } from './legacy-audio-profile.ts';

export type LegacyAudioImportRequest = { type: 'open'; input: Blob | ArrayBuffer; format: LegacyAudioImportFormat } | { type: 'read' };
export type LegacyAudioImportResponse =
	| { type: 'opened'; sampleRate: number; channelCount: number; frameCount: number }
	| { type: 'pcm'; pcm: Float32Array<ArrayBuffer> }
	| { type: 'end' }
	| { type: 'error'; message: string };
