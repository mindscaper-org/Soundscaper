/* SPDX-License-Identifier: AGPL-3.0-only */

import { releaseTransientNodes, type AudioNodeArray } from './audio-node-utils.ts';
import { disposeEffectNodeBindings } from './effect-rack.ts';

interface DisposableAudioGraph {
	readonly abortController?: AbortController;
	readonly sources?: Iterable<{ stop(): void }> & { clear(): void };
	readonly nodes?: AudioNodeArray;
	readonly effectNodes?: { clear(): void };
	readonly effectAnalysers?: { clear(): void };
	readonly effectMessageSequences?: { clear(): void };
	readonly parameterRegistry?: { clear(): void };
}

export function disposeGraph(graph: DisposableAudioGraph, stopSources: boolean): void {
	disposeGraphSources(graph, stopSources);
	for (const node of [...(graph.nodes || [])].reverse()) {
		disposeEffectNodeBindings(node);
		try { node.disconnect(); } catch { /* It may already be disconnected. */ }
	}
	graph.effectNodes?.clear?.();
	graph.effectAnalysers?.clear?.();
	graph.effectMessageSequences?.clear?.();
	graph.parameterRegistry?.clear?.();
}

/** Retire a transport schedule while preserving the mixer it connected to. */
export function disposeGraphSources(graph: DisposableAudioGraph, stopSources: boolean): void {
	graph.abortController?.abort?.();
	if (stopSources) {
		for (const source of graph.sources || []) {
			try { source.stop(); } catch { /* It may already have ended. */ }
		}
	}
	const transientNodes = graph.nodes?.transientNodes;
	if (transientNodes) {
		const nodes = [...transientNodes].reverse();
		for (const node of nodes) disposeEffectNodeBindings(node);
		releaseTransientNodes(transientNodes, nodes);
	}
	graph.sources?.clear?.();
}
