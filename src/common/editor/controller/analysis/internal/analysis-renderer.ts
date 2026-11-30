/* SPDX-License-Identifier: AGPL-3.0-only */

import type { ParameterAddress } from '../../../parameter-address.ts';
import { createLocalizedError } from '../../../../i18n/presentation-message.ts';
import type { ProjectFeatureRequirementsManifest } from '../../../project-feature-requirements.ts';
import { reconcileProjectOwnedFeatureRequirements } from '../../../project-owned-feature-requirements.ts';
import { isSoundscaperProductionProject } from '../../../project-schema-version.ts';
import type { AnalysisAudioBuffer, AnalysisRange } from '../analysis-service.ts';
import { projectAnalysisTrackDetectors } from './analysis-track-detectors.ts';
import { projectTrackFolderMediaStateV12, inheritTrackFolderMediaStateProjectionV12 } from '../../../track-folder-media-runtime.ts';

/** Group, send and cue strips gate audibility exactly like tracks do. */
export interface AnalysisRenderMixerStrip {
	readonly mute?: boolean;
	readonly solo?: boolean;
}

export interface AnalysisRenderMixer {
	readonly groups?: readonly AnalysisRenderMixerStrip[];
	readonly sends?: readonly AnalysisRenderMixerStrip[];
	readonly cues?: readonly AnalysisRenderMixerStrip[];
}

export interface AnalysisRenderProject {
	readonly tracks: readonly { readonly id: string; readonly type: string; readonly mute?: boolean; readonly solo?: boolean }[];
	readonly master: unknown;
	readonly automationLanes?: readonly Readonly<{ readonly address: ParameterAddress }>[];
	readonly mixer?: AnalysisRenderMixer;
	readonly featureRequirements?: ProjectFeatureRequirementsManifest;
}

export interface AnalysisRenderDependencies<Project extends AnalysisRenderProject, Buffers> {
	readonly getProject: () => Project;
	readonly getSelectedTrackId: () => string | null;
	readonly cloneProject: (project: Project) => Project;
	readonly projectSampleRate: () => number;
	readonly hasMissingTimelineSources: () => boolean;
	readonly sourceBuffers: Buffers;
	readonly copy: Readonly<{ localSourcesMissing: string; audioTrackRequired: string; analysisScopeInvalid: string }>;
	readonly renderSnapshot: (
		project: Project,
		options: AnalysisRange & { readonly includeTail: false; readonly preRollFrames: number },
		buffers: Buffers,
		signal: AbortSignal | null,
	) => Promise<AnalysisAudioBuffer>;
}

const audibleStrips = <Strip extends AnalysisRenderMixerStrip>(strips: readonly Strip[]): Strip[] =>
	strips.map((strip) => ({ ...strip, mute: false, solo: false }));

/**
 * A soloed or muted bus gates the whole mix, so isolating one track means neutralizing the mixer
 * strips as well; routing, gain, pan and bus effects stay exactly as the document authored them.
 */
function isolateMixer(mixer: AnalysisRenderMixer): AnalysisRenderMixer {
	return { ...mixer,
		...(mixer.groups ? { groups: audibleStrips(mixer.groups) } : {}),
		...(mixer.sends ? { sends: audibleStrips(mixer.sends) } : {}),
		...(mixer.cues ? { cues: audibleStrips(mixer.cues) } : {}),
	};
}

function neutralMaster(project: AnalysisRenderProject) {
	const { master } = project;
	const neutral = { gain: 1, effects: [] };
	return isSoundscaperProductionProject(project) && master && typeof master === 'object'
		? { ...master, ...neutral, pan: 0, mute: false, solo: false, effectsActive: false }
		: neutral;
}

/** Render the selected mix on a detached document; analysis never authors mixer state. */
export function createAnalysisRenderer<Project extends AnalysisRenderProject, Buffers>(
	dependencies: AnalysisRenderDependencies<Project, Buffers>,
) {
	return async (
		scope: string,
		range: AnalysisRange,
		signal: AbortSignal | null = null,
		selectedTrackId: string | null = dependencies.getSelectedTrackId(),
	): Promise<AnalysisAudioBuffer> => {
		if (dependencies.hasMissingTimelineSources()) throw createLocalizedError(Error, dependencies.copy, 'localSourcesMissing');
		let snapshot = dependencies.cloneProject(dependencies.getProject());
		if (scope === 'track') {
			const selected = snapshot.tracks.find((track) => track.id === selectedTrackId);
			if (!selected || selected.type !== 'audio') throw createLocalizedError(Error, dependencies.copy, 'audioTrackRequired');
			// Resolve ancestry once, before the isolated target overrides audibility.
			const inherited = projectTrackFolderMediaStateV12(snapshot);
			const master = neutralMaster(inherited);
			const isolated = projectAnalysisTrackDetectors(inherited, selected.id, master) ?? { ...inherited,
				tracks: inherited.tracks.map((track) => track.type === 'audio'
					? { ...track, mute: track.id !== selected.id, solo: false } : track),
				master,
				...(inherited.automationLanes ? { automationLanes: inherited.automationLanes.filter(({ address }) =>
					address.kind === 'edge' || (address.strip.kind !== 'master'
						&& !(address.kind === 'strip' && address.parameterId === 'mute'))) } : {}),
				...(inherited.mixer ? { mixer: isolateMixer(inherited.mixer) } : {}),
			};
			const manifest = isolated.featureRequirements;
			snapshot = inheritTrackFolderMediaStateProjectionV12(inherited, isSoundscaperProductionProject(isolated) && manifest
				? { ...isolated, featureRequirements: reconcileProjectOwnedFeatureRequirements(isolated as unknown as Readonly<Record<string, unknown>>, manifest) }
				: isolated);
		} else if (scope !== 'master') throw createLocalizedError(RangeError, dependencies.copy, 'analysisScopeInvalid');
		return dependencies.renderSnapshot(snapshot, {
			startFrame: range.startFrame, endFrame: range.endFrame, includeTail: false,
			preRollFrames: Math.min(range.startFrame, dependencies.projectSampleRate() * 10),
		}, dependencies.sourceBuffers, signal);
	};
}
