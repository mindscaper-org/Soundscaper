/* SPDX-License-Identifier: AGPL-3.0-only */

import { isAudacityLiveEffect } from '../audacity-effects/live-capabilities.js';
import { MAX_EFFECT_PLAYBACK_RUN, effectPlaybackRunParameter } from '../effect-playback-run.ts';
import { BITCRUSHER_EFFECT_TYPE } from '../first-party-effects/bitcrusher/definition.js';
import { isBandDynamicsEffect } from '../first-party-effects/dynamics/definition.ts';
import { isStandardEffect } from '../first-party-effects/standard/definition.ts';
import { soundscaperNativeAudioOutputChannelCount } from '../soundscaper-native-audio-renderer.ts';
import { setParam } from './audio-node-utils.ts';
import { cpuProfileControl } from './cpu-profile-instrumentation.ts';
import { disposeGraph, disposeGraphSources } from './dispose-project-graph.ts';
import { effectLatencyFrames } from './effect-rack.ts';
import { buildDetachedPlaybackMixer } from './playback-graph.ts';
import { isParametricEqType, projectEffectRacks } from './project-effects.ts';
import { ENGINE_EMIT_PARAMETRIC_EQ_ERROR } from './runtime-symbols.ts';
import { isStandardDelayRuntimeLoaded, standardDelayNeedsRuntime } from './standard-effect-node.ts';
import { cancelUnstartedProjectAutomation } from './unstarted-playback-start.ts';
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
	readonly hasAutomation: boolean;
	owner: EngineRuntimeHost;
	scheduleFloor: number;
	nextRun: number;
	failed: boolean;
}

const enabled = new WeakSet<object>();
const parked = new WeakMap<EngineRuntimeHost, WarmPlaybackMixer>();
const active = new WeakMap<ProjectGraph, WarmPlaybackMixer>();

export function enableWarmPlaybackMixer(engine: object): void {
	enabled.add(engine);
}

export function inheritWarmPlaybackMixer(engine: EngineRuntimeHost, candidate: EngineRuntimeHost): void {
	if (enabled.has(engine)) enableWarmPlaybackMixer(candidate);
}

export function promoteWarmPlaybackMixer(engine: EngineRuntimeHost, graph: ProjectGraph | null): void {
	discardWarmPlaybackMixer(engine);
	const mixer = graph && active.get(graph);
	if (mixer) mixer.owner = engine;
}

function canUseWarmPlaybackMixer(engine: EngineRuntimeHost): boolean {
	return enabled.has(engine) && !engine.disposed && !cpuProfileControl();
}

function hasResettableMixer(project: EngineProject, context: EngineAudioContext): boolean {
	// Retained processors must be able to reset at the source clock. Native
	// delay lines used for latency compensation have their own persistent PCM.
	for (const { effects } of projectEffectRacks(project)) {
		for (const effect of effects) {
			if (effect.enabled === false || effect.bypassed === true) continue;
			const type = String(effect.type || effect.kind || '').toLowerCase();
			if (effectLatencyFrames(effect, context.sampleRate)
				|| (standardDelayNeedsRuntime(type, effect.params) && !isStandardDelayRuntimeLoaded(context))
				|| !(isStandardEffect(type) || isParametricEqType(type) || isBandDynamicsEffect(type)
					|| isAudacityLiveEffect(type) || type === BITCRUSHER_EFFECT_TYPE)) return false;
		}
	}
	return true;
}

function hasMixerAutomation(project: EngineProject): boolean {
	const { master, tracks, mixer, automationLanes } = project;
	return Boolean(automationLanes?.length || master?.envelope?.length
		|| [tracks, mixer?.groups, mixer?.sends, mixer?.cues].some(owners => owners?.some(owner => owner.envelope?.length)));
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

export function isWarmPlaybackRun(graph: ProjectGraph): boolean {
	return active.has(graph);
}

export function prepareWarmPlaybackMixer(engine: EngineRuntimeHost): void {
	const previous = parked.get(engine);
	if (previous && isCurrentMixer(engine, previous)) return;
	discardWarmPlaybackMixer(engine);
	const { context, project } = engine;
	if (!context || !project || !canUseWarmPlaybackMixer(engine) || !hasResettableMixer(project, context)) return;
	let mixer: WarmPlaybackMixer | null = null;
	const graph = buildDetachedPlaybackMixer(engine, context, project, error => {
		if (!mixer) return;
		const { owner } = mixer;
		if (parked.get(owner) === mixer) {
			discardWarmPlaybackMixer(owner);
			return;
		}
		if (owner.graph && active.get(owner.graph) === mixer) {
			mixer.failed = true;
			owner[ENGINE_EMIT_PARAMETRIC_EQ_ERROR](error);
		}
	});
	const effectRuns = graph.nodes.map(node => node as AudioWorkletNode)
		.filter(node => node.port).map(node => node.parameters?.get(effectPlaybackRunParameter.name));
	const hasAutomation = hasMixerAutomation(project);
	if (!graph.outputGate || graph.latencyFrames || effectRuns.some(param => !param)
		|| (hasAutomation && graph.parameterRegistry.entries().some(target => target.binding.kind === 'message'))) {
		disposeGraph(graph, true);
		return;
	}
	const runs = effectRuns.filter(param => param !== undefined);
	for (const param of runs) setParam(param, 0, context.currentTime);
	mixer = {
		context, project, selection: engine.projectGraphSelection, metering: engine.meterListeners.size > 0,
		nativeOutputChannels: soundscaperNativeAudioOutputChannelCount(context),
		graph, output: graph.outputGate, effectRuns: runs, hasAutomation, owner: engine, scheduleFloor: 0, nextRun: 2, failed: false,
	};
	parked.set(engine, mixer);
}

export function takeWarmPlaybackMixer(engine: EngineRuntimeHost, destination: AudioNode): ProjectGraph | null {
	prepareWarmPlaybackMixer(engine);
	const mixer = parked.get(engine);
	if (!mixer) return null;
	parked.delete(engine);
	// The scheduler leaves a lead before writing the new source's native
	// automation. Cancel from beyond the static values set on graph creation.
	mixer.scheduleFloor = mixer.context.currentTime + 1 / mixer.context.sampleRate;
	mixer.output.connect(destination);
	// Each run owns its own cancellation, transient node collection and sources.
	// Late callbacks can only retire the run that created them.
	const graph: ProjectGraph = {
		...mixer.graph, nodes: [...mixer.graph.nodes], sources: new Set(), abortController: new AbortController(),
	};
	active.set(graph, mixer);
	return graph;
}

export function warmPlaybackMixerStart(graph: ProjectGraph, openOutput = true): ((time: number) => void) | undefined {
	const mixer = active.get(graph);
	if (!mixer) return undefined;
	return (time) => {
		const run = mixer.nextRun++;
		for (const param of mixer.effectRuns) setParam(param, run, time);
		if (openOutput) setParam(mixer.output.gain, 1, time);
	};
}

export function parkWarmPlaybackMixer(engine: EngineRuntimeHost, graph: ProjectGraph): boolean {
	const mixer = active.get(graph);
	if (!mixer || mixer.nextRun > MAX_EFFECT_PLAYBACK_RUN || !isCurrentMixer(engine, mixer)) return false;
	active.delete(graph);
	const time = mixer.context.currentTime;
	for (const param of [mixer.output.gain, ...mixer.effectRuns]) {
		param.cancelScheduledValues?.(time);
		setParam(param, 0, time);
	}
	mixer.output.disconnect();
	if (mixer.hasAutomation) cancelUnstartedProjectAutomation(
		Math.max(time, mixer.scheduleFloor), graph.projectGainParams, graph.parameterRegistry,
	);
	disposeGraphSources(graph, true);
	discardWarmPlaybackMixer(engine);
	parked.set(engine, mixer);
	return true;
}
