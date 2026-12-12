/* SPDX-License-Identifier: AGPL-3.0-only */

import { createAudioEditorController } from '../common/editor/app.js';
import type { ControllerOptions } from '../common/editor/controller/composition/controller-options.ts';
import { createSoundscaperRenderEngine } from './editor-render-engine.ts';

/** Compose Soundscaper’s shared controller for a visible editor or an isolated file batch. */
export function createSoundscaperEditorCore(options: Omit<ControllerOptions, 'productId' | 'headless'>) {
	return createAudioEditorController(null, {
		...options,
		engineFactory: options.engineFactory ?? createSoundscaperRenderEngine,
		productId: 'soundscaper',
		headless: true,
	});
}
