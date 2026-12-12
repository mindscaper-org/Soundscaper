/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineRuntimeOptions } from '../common/editor/engine/lifecycle.ts';
import type { EngineLoadProjectOptions, EngineSourceBufferInput } from '../common/editor/engine/public-api.ts';
import { WebAudioEditorEngine } from '../common/editor/engine/runtime-class.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { isSoundscaperProductionProject } from '../common/editor/project-schema-version.ts';
import { brandRuntimeProjectProjection, isRuntimeProjectProjection } from '../common/editor/runtime-clip-projection.ts';
import { inheritTrackFolderMediaStateProjectionV12 } from '../common/editor/track-folder-media-runtime.ts';
import { projectSoundscaperMixerChannelMaps } from './editor-mixer-channel-maps.ts';

class SoundscaperRenderEngine extends WebAudioEditorEngine {
	override loadProject(project: EngineProject | null, sources?: EngineSourceBufferInput, options?: EngineLoadProjectOptions): this {
		super.loadProject(projectForRender(project), sources, options);
		return this;
	}
}

export function createSoundscaperRenderEngine(options?: EngineRuntimeOptions): WebAudioEditorEngine {
	return new SoundscaperRenderEngine(options);
}

function projectForRender(project: EngineProject | null): EngineProject | null {
	if (!isRuntimeProjectProjection(project) || !isSoundscaperProductionProject(project)) return project;
	// An isolated export clip can narrow its track after the delivery projection.
	const projected = projectSoundscaperMixerChannelMaps(project);
	return projected === project ? project
		: inheritTrackFolderMediaStateProjectionV12(project, brandRuntimeProjectProjection(projected));
}
