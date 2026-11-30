/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions, EngineSourceBufferInput } from './public-api.ts';

export type ProductAudioMixRenderer = (project: unknown, range: EngineRenderMixOptions, signal: AbortSignal | null,
	stagedSources?: EngineSourceBufferInput) => Promise<Readonly<{
	channels: readonly Float32Array[];
	sampleRate: number;
	frameCount: number;
}> | null>;
