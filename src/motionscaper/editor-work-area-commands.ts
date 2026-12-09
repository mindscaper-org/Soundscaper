/* SPDX-License-Identifier: AGPL-3.0-only */

import { normalizeMotionWorkArea, type MotionWorkArea } from '../common/editor/motion-composition-work-area.ts';
import { compareRationals } from '../common/editor/timeline-time.ts';
import { freezeMotionValue, motionId } from '../common/editor/motion-values.ts';
import { normalizeMotionscaperProject } from './editor-project-validation.ts';
import { applyMotionscaperCommands, type MotionscaperProjectCommand } from './editor-project-commands.ts';

export function createMotionscaperWorkAreaCommands(options: Readonly<{ project: unknown; compositionId: string; workArea: MotionWorkArea | null }>): readonly MotionscaperProjectCommand[] {
	const project = normalizeMotionscaperProject(options.project); const compositionId = motionId(options.compositionId);
	const current = project.compositions.find(({ id }) => id === compositionId); if (!current) throw new ReferenceError(`Motion composition ${compositionId} is missing.`);
	const { workArea: previous, ...composition } = current;
	const workArea = options.workArea === null ? undefined : normalizeMotionWorkArea(options.workArea, current.durationFrames);
	if (previous === workArea || (previous && workArea && compareRationals(previous.startFrame, workArea.startFrame) === 0
		&& compareRationals(previous.endFrame, workArea.endFrame) === 0)) return Object.freeze([]);
	const commands: readonly MotionscaperProjectCommand[] = [{ type: 'composition/replace', composition: workArea ? { ...composition, workArea } : composition }];
	applyMotionscaperCommands(project, commands); return freezeMotionValue(commands);
}
