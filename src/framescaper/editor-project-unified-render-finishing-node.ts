/* SPDX-License-Identifier: AGPL-3.0-only */

import { compareCodeUnits } from '../common/editor/code-unit-order.ts';
import type { UnifiedExactRenderFinishingNode, UnifiedExactRenderVisualNode } from '../common/editor/unified-exact-render-plan.ts';
import type { FramescaperProjectFinishing } from './editor-project-finishing.ts';
import { generatedNodeId, type FramescaperUnifiedRenderFoundation } from './editor-project-unified-render-core.ts';

export function createFramescaperUnifiedFinishingNode(
	project: FramescaperProjectFinishing,
	foundation: FramescaperUnifiedRenderFoundation,
	visualNodes: readonly UnifiedExactRenderVisualNode[],
): UnifiedExactRenderFinishingNode {
	const sequenceId = foundation.authority.sequenceId;
	const colorContexts = project.videoColorContexts.filter((context) => context.sequenceId === sequenceId);
	if (colorContexts.length !== 1) throw new ReferenceError('finishing render requires exactly one sequence color context.');
	const audioTracks = records(project.tracks, 'finishing render tracks').filter((track) => track.type === 'audio')
		.map((track) => ({
			id: String(track.id),
			effectIds: effectIds(track.effects),
		})).sort(compareIds);
	const master = record(project.master, 'finishing render master');
	const sourceIdByNodeId = new Map(Array.from(foundation.sourceNodeIdById, ([sourceId, nodeId]) => [nodeId, sourceId]));
	const clipIds = new Set<string>();
	const sourceIds = new Set<string>();
	for (const node of foundation.baseNodes) {
		if (node.kind !== 'clip') continue;
		clipIds.add(String(node.clipId));
		const sourceId = sourceIdByNodeId.get(String(node.sourceNodeId));
		if (sourceId !== undefined) sourceIds.add(sourceId);
	}
	const modelIds = new Set<string>();
	for (const node of visualNodes) {
		modelIds.add(node.modelId);
		if (!('source' in node.authoredState)) continue;
		clipIds.add(node.authoredState.clip.id);
		sourceIds.add(node.authoredState.source.id);
	}
	return {
		kind: 'finishing',
		nodeId: generatedNodeId('finishing', sequenceId, foundation.projectIdentities),
		sequenceId,
		colorContext: colorContexts[0]!,
		sourceInterpretations: [...project.videoSourceColorInterpretations].sort(compareSourceIds),
		visualPresentations: project.videoVisualPresentations.filter(({ owner }) => {
			if (owner.kind === 'source' || owner.kind === 'generator') return sourceIds.has(owner.id);
			if (owner.kind === 'clip') return clipIds.has(owner.id);
			return modelIds.has(owner.id);
		}).sort(compareIds),
		processorStacks: [...project.videoProcessorStacks].sort(compareIds),
		motionAnalyses: [...project.videoMotionAnalyses].sort(compareIds),
		captionTracks: project.videoCaptionTracks
			.filter((track) => track.sequenceId === sequenceId).sort(compareIds),
		captionDisposition: 'sidecar-only',
		audioContext: {
			audioTracks,
			masterEffectIds: effectIds(master.effects),
			masterChannels: positiveInteger(project.masterChannels, 'finishing render master channels'),
			automationLanes: [...project.automationLanes].sort(compareIds),
			mixer: project.mixer,
		},
	};
}

function effectIds(value: unknown): string[] {
	if (!Array.isArray(value)) throw new TypeError('finishing render audio effects must be an array.');
	return value.map((effect, index) => {
		if (!effect || typeof effect !== 'object' || Array.isArray(effect)
			|| typeof (effect as Readonly<Record<string, unknown>>).id !== 'string') {
			throw new TypeError(`finishing render audio effect ${String(index)} requires an identity.`);
		}
		return String((effect as Readonly<Record<string, unknown>>).id);
	}).sort(compareCodeUnits);
}

function record(value: unknown, name: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${name} must be an object.`);
	return value as Record<string, unknown>;
}

function records(value: unknown, name: string): Record<string, unknown>[] {
	if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
	return value.map((item, index) => record(item, `${name}[${String(index)}]`));
}

function positiveInteger(value: unknown, name: string): number {
	if (!Number.isSafeInteger(value) || Number(value) < 1) throw new RangeError(`${name} must be positive.`);
	return Number(value);
}

function compareIds(left: Readonly<{ id: string }>, right: Readonly<{ id: string }>): number {
	return compareCodeUnits(left.id, right.id);
}

function compareSourceIds(
	left: Readonly<{ sourceId: string }>,
	right: Readonly<{ sourceId: string }>,
): number {
	return compareCodeUnits(left.sourceId, right.sourceId);
}
