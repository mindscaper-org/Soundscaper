/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRenderMixOptions } from './public-api.ts';

export type ProductAudioMixRenderer = (project: unknown, range: EngineRenderMixOptions, signal: AbortSignal | null) => Promise<Readonly<{
	channels: readonly Float32Array[];
	sampleRate: number;
	frameCount: number;
}> | null>;
