/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MotionProjectSettings } from '../../../../motionscaper/editor-document-session.ts';
import type { MotionDocumentCommand } from './shell-menu.ts';

export function motionStartingComposition(title: string): MotionProjectSettings {
	return { title, width: 1920, height: 1080, frameRate: { num: 30, den: 1 }, durationFrames: 300 };
}

export function motionCommandNeedsComposition(command: MotionDocumentCommand): boolean {
	return command !== 'new' && command !== 'open' && command !== 'library' && command !== 'after-effects' && command !== 'render-queue';
}
