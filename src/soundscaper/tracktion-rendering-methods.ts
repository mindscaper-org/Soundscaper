/* SPDX-License-Identifier: AGPL-3.0-only */

import { engineRenderDispatchMethods } from '../common/editor/engine/rendering-dispatch.ts';
import type { engineRenderingMethods as WebAudioRenderingMethods } from '../common/editor/engine/rendering.ts';

const requireTracktionRenderer = (): Promise<never> => Promise.reject(new Error('A Tracktion timeline renderer is required.'));

export const engineRenderingMethods = {
	renderMix: requireTracktionRenderer,
	renderMixRealtime: requireTracktionRenderer,
	...engineRenderDispatchMethods,
} satisfies typeof WebAudioRenderingMethods;
