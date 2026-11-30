/* SPDX-License-Identifier: AGPL-3.0-only */

import { clipNeedsTimePitchRender } from '../../../clip-time-pitch-cache.js';
import { clipTimePitchPlaybackProjection } from '../../../clip-time-pitch-playback-projection.ts';
import type { PrepareSpectrogramProcessedPcm, SpectrogramProcessedPcm } from '../../../spectrogram-processed-pcm-contract.ts';
import type { ProjectVisualClip, ProjectVisualProject, ProjectVisualSource } from '../../document/project-visual-types.ts';
import type { ClipTimePitchCacheEntry, ClipTimePitchCachePort } from '../clip-time-pitch-service.ts';
import type { SourceRuntimeCompositionDependencies } from '../source-runtime-composition-types.ts';

export interface ProcessedSpectrogramDependencies {
	getProject(): ProjectVisualProject | null;
	captureAuthority(projectId: string): () => void;
	readonly cache: Pick<ClipTimePitchCachePort, 'prepareCommittedOutput'>;
	readonly openProductSpectrogramPcm?: SourceRuntimeCompositionDependencies['openProductSpectrogramPcm'];
	open(entry: ClipTimePitchCacheEntry): SpectrogramProcessedPcm;
}

/** Request the exact committed transform without materializing an AudioBuffer. */
export function processedSpectrogramPreparation(
	dependencies: ProcessedSpectrogramDependencies,
	project: ProjectVisualProject,
	clip: ProjectVisualClip,
	source: ProjectVisualSource,
): PrepareSpectrogramProcessedPcm | undefined {
	const playbackClip = clipTimePitchPlaybackProjection(project, clip, source);
	if (clip.warpMap != null || !clipNeedsTimePitchRender(playbackClip)) return undefined;
	return async signal => {
		const assertAuthority = dependencies.captureAuthority(project.id);
		const assertCurrent = (): void => {
			signal.throwIfAborted();
			assertAuthority();
			if (dependencies.getProject() !== project) throw new DOMException('The spectral recording changed.', 'AbortError');
		};
		assertCurrent();
		let pcm: SpectrogramProcessedPcm;
		if (dependencies.openProductSpectrogramPcm) {
			pcm = await dependencies.openProductSpectrogramPcm(project, clip, source, signal);
			try { assertCurrent(); } catch (error) { await pcm.dispose(); throw error; }
		} else {
			const entry = await dependencies.cache.prepareCommittedOutput(playbackClip, source, { signal, projectSampleRate: typeof project.sampleRate === 'number' ? project.sampleRate : undefined });
			assertCurrent();
			pcm = dependencies.open(entry);
		}
		return Object.freeze({
			frameCount: pcm.frameCount,
			async readWindow(start: number, end: number, readSignal: AbortSignal) {
				assertCurrent(); readSignal.throwIfAborted();
				const window = await pcm.readWindow(start, end, readSignal);
				assertCurrent(); readSignal.throwIfAborted(); return window;
			},
			dispose: () => pcm.dispose(),
		});
	};
}
