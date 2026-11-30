/* SPDX-License-Identifier: AGPL-3.0-only */

import { effectRackMatchesTrack, projectEffectRacks } from './project-effects.ts';
import type { EngineProject } from './types.ts';

export function projectUsesAiDenoise(project: EngineProject | null | undefined,
	options: Readonly<{ trackId?: unknown; includeMaster?: boolean }> = {},
): boolean {
	return [...projectEffectRacks(project)].some(rack =>
		!(rack.scope === 'master' && options.includeMaster === false)
		&& effectRackMatchesTrack(project, rack, options.trackId)
		&& rack.effects.some(effect => effect.type === 'ai-denoise' && effect.enabled !== false && effect.bypassed !== true));
}
