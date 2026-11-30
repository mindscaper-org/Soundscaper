/* SPDX-License-Identifier: AGPL-3.0-only */

import { isStandardFilterEffect } from '../first-party-effects/standard/filters-definition.ts';
import { soundscaperNativeAudioOutputChannelCount } from '../soundscaper-native-audio-renderer.ts';
import { setParam } from './audio-node-utils.ts';
import { cpuProfileControl } from './cpu-profile-instrumentation.ts';
import { disposeGraph, disposeGraphSources } from './dispose-project-graph.ts';
import { parallelStackPlaybackEnabled } from './parallel-stack-playback.ts';
import { buildDetachedPlaybackMixer } from './playback-graph.ts';
import { projectEffectRacks } from './project-effects.ts';
import { ENGINE_EMIT_PARAMETRIC_EQ_ERROR } from './runtime-symbols.ts';
import { isStandardEffectNode, standardEffectPlaybackRunParam } from './standard-effect-node.ts';
import type { ProjectGraph } from './project-graph.ts';
import type { ProjectGraphSelection } from './project-graph-selection.ts';
import type { EngineAudioContext } from './public-api.ts';
import type { EngineRuntimeHost } from './runtime-types.ts';
import type { EngineProject } from './types.ts';

interface WarmPlaybackMixer {
	readonly context: EngineAudioContext;
	readonly project: EngineProject;
	readonly selection: ProjectGraphSelection | null;
	readonly metering: boolean;
	readonly nativeOutputChannels: number | null;
	readonly graph: ProjectGraph;
	readonly output: GainNode;
	readonly effectRuns: AudioParam[];
	nextRun: number;
	failed: boolean;
}

const enabled = new WeakSet<object>();
const parked = new WeakMap<EngineRuntimeHost, WarmPlaybackMixer>();
const active = new WeakMap<ProjectGraph, WarmPlaybackMixer>();

export function enableWarmPlaybackMixer(engine: object): void {
	enabled.add(engine);
}

function canUseWarmPlaybackMixer(engine: EngineRuntimeHost): boolean {
	return enabled.has(engine) && !engine.disposed && !cpuProfileControl() && !parallelStackPlaybackEnabled(engine);
}

function hasResettableMixer(project: EngineProject): boolean {
	const { master, tracks, mixer, automationLanes } = project;
	// Authored automation windows and processors with external or non-resettable
	// state continue to use a fresh graph. Clip envelopes travel with their sources.
	if (automationLanes?.length || master?.envelope?.length
		|| [tracks, mixer?.groups, mixer?.sends, mixer?.cues].some(owners => owners?.some(owner => owner.envelope?.length))) return false;
	for (const { effects } of projectEffectRacks(project)) {
		for (const effect of effects) {
			if (effect.enabled === false || effect.bypassed === true) continue;
			const type = String(effect.type || effect.kind || '').toLowerCase();
			if (type !== 'tremolo' && !isStandardFilterEffect(type)) return false;
		}
	}
	return true;
}

function isCurrentMixer(engine: EngineRuntimeHost, mixer: WarmPlaybackMixer): boolean {
	return !mixer.failed && mixer.context.state !== 'closed' && canUseWarmPlaybackMixer(engine)
		&& engine.context === mixer.context && engine.project === mixer.project
		&& engine.projectGraphSelection === mixer.selection && (engine.meterListeners.size > 0) === mixer.metering
		&& soundscaperNativeAudioOutputChannelCount(mixer.context) === mixer.nativeOutputChannels;
}

export function discardWarmPlaybackMixer(engine: EngineRuntimeHost): void {
	const mixer = parked.get(engine);
	if (!mixer) return;
	parked.delete(engine);
	disposeGraph(mixer.graph, true);
}

export function prepareWarmPlaybackMixer(engine: EngineRuntimeHost): void {
	const previous = parked.get(engine);
	if (previous && isCurrentMixer(engine, previous)) return;
	discardWarmPlaybackMixer(engine);
	const { context, project } = engine;
	if (!context || !project || !canUseWarmPlaybackMixer(engine) || !hasResettableMixer(project)) return;
	const graph = buildDetachedPlaybackMixer(engine, context, project, error => {
		if (parked.get(engine)?.graph === graph) {
			discardWarmPlaybackMixer(engine);
			return;
		}
		const mixer = engine.graph && active.get(engine.graph);
		if (mixer?.graph === graph) {
			mixer.failed = true;
			engine[ENGINE_EMIT_PARAMETRIC_EQ_ERROR](error);
		}
	});
	const effectRuns = graph.nodes.filter(isStandardEffectNode).map(standardEffectPlaybackRunParam);
	if (!graph.outputGate || graph.latencyFrames || effectRuns.some(param => !param)) {
		disposeGraph(graph, true);
		return;
	}
	const runs = effectRuns.filter(param => param !== null);
	for (const param of runs) setParam(param, 0, context.currentTime);
	parked.set(engine, {
		context, project, selection: engine.projectGraphSelection, metering: engine.meterListeners.size > 0,
		nativeOutputChannels: soundscaperNativeAudioOutputChannelCount(context),
		graph, output: graph.outputGate, effectRuns: runs, nextRun: 2, failed: false,
	});
}

export function takeWarmPlaybackMixer(engine: EngineRuntimeHost, destination: AudioNode): ProjectGraph | null {
	prepareWarmPlaybackMixer(engine);
	const mixer = parked.get(engine);
	if (!mixer) return null;
	parked.delete(engine);
	mixer.output.connect(destination);
	// Each run owns its own cancellation, transient node collection and sources.
	// Late callbacks can only retire the run that created them.
	const graph: ProjectGraph = {
		...mixer.graph, nodes: [...mixer.graph.nodes], sources: new Set(), abortController: new AbortController(),
	};
	active.set(graph, mixer);
	return graph;
}

export function warmPlaybackMixerStart(graph: ProjectGraph): ((time: number) => void) | undefined {
	const mixer = active.get(graph);
	if (!mixer) return undefined;
	return (time) => {
		const run = mixer.nextRun++;
		for (const param of mixer.effectRuns) setParam(param, run, time);
		setParam(mixer.output.gain, 1, time);
	};
}

export function parkWarmPlaybackMixer(engine: EngineRuntimeHost, graph: ProjectGraph): boolean {
	const mixer = active.get(graph);
	if (!mixer || mixer.nextRun > 16_777_216 || !isCurrentMixer(engine, mixer)) return false;
	active.delete(graph);
	const time = mixer.context.currentTime;
	for (const param of [mixer.output.gain, ...mixer.effectRuns]) {
		param.cancelScheduledValues?.(time);
		setParam(param, 0, time);
	}
	mixer.output.disconnect();
	disposeGraphSources(graph, true);
	discardWarmPlaybackMixer(engine);
	parked.set(engine, mixer);
	return true;
}
