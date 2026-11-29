/* SPDX-License-Identifier: AGPL-3.0-only */

import type { DynamicsAnalysisWindow } from '../common/editor/engine/dynamics-analysis-telemetry.ts';
import type { EnginePublicApi } from '../common/editor/engine/public-api.ts';
import { projectRackEffect } from '../common/editor/engine/project-effects.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { TracktionProjectBridge } from './tracktion-project-contract.ts';
import { canUpdateTracktionRackSettings, isTracktionDynamicsAnalysisType, isTracktionRackSettingsType, readTracktionDynamicsAnalysis,
	tracktionRackEffectId, tracktionRackSettings, type TracktionRackSettingsCommand } from './tracktion-rack-settings-contract.ts';

type ConfigureRackEffect = EnginePublicApi['configureRackEffect'];
type ActiveEdit = Readonly<{ project: EngineProject; sessionId: string }>;
type Activity = { key: string; reading: DynamicsAnalysisWindow | null; sourceSequence: number; pending: boolean; nextRead: number };
type SettingsRequest = TracktionRackSettingsCommand & Readonly<{ sessionId: string }>;
export type SendTracktionRackSettings = (command: SettingsRequest) => Promise<unknown>;

/** A preview and its subsequent document commit can share one native acknowledgment. */
export function createTracktionRackSettingsSender(request: SendTracktionRackSettings) {
	const sent = new Map<string, { command: SettingsRequest; reply: Promise<unknown> }>();
	const send: SendTracktionRackSettings = command => {
		const { rackId, sessionId, effectType, settings } = command;
		const previous = sent.get(rackId);
		const prior = previous?.command;
		if (previous && prior?.sessionId === sessionId && prior.effectType === effectType
			&& Object.entries(prior.settings).every(([key, value]) => settings[key] === value)) return previous.reply;
		const reply: Promise<unknown> = request(command).catch((error: unknown) => {
			if (sent.get(rackId)?.reply === reply) sent.delete(rackId);
			throw error;
		});
		sent.set(rackId, { command, reply });
		return reply;
	};
	return { send, clear: () => sent.clear() };
}

export function createTracktionRackSettingsControl(engine: Pick<EnginePublicApi, 'configureRackEffect'>, send: SendTracktionRackSettings,
	active: () => ActiveEdit | null): ConfigureRackEffect {
	const configure = engine.configureRackEffect.bind(engine);
	let revision = 0;
	return (scope, targetId, effectId, params, options) => {
		const current = active();
		if (!current) return configure(scope, targetId, effectId, params, options);
		const effect = projectRackEffect(current.project, scope, targetId, effectId);
		if (!isTracktionRackSettingsType(effect?.type) || effect.enabled === false || effect.bypassed === true) {
			return configure(scope, targetId, effectId, params, options);
		}
		const effectType = effect.type;
		const settings = tracktionRackSettings(effectType, { ...effect.params, ...params });
		if (effectType === 'noise-gate') {
			const { sampleRate } = current.project;
			if (sampleRate !== undefined && (settings.gateFrequency ?? 0) >= sampleRate / 2) {
				throw new RangeError('Noise Gate frequency must be below Nyquist.');
			}
		}
		const previous = tracktionRackSettings(effectType, effect.params ?? {});
		if (!canUpdateTracktionRackSettings(effectType, previous, settings, current.project.sampleRate)) return false;
		const rackId = tracktionRackEffectId(scope, targetId, effectId);
		void send({ kind: 'setRackEffectSettings', sessionId: current.sessionId, rackId, effectType, settings }).catch(console.error);
		return ++revision;
	};
}

export function createTracktionDynamicsAnalysis(bridge: TracktionProjectBridge, active: () => ActiveEdit | null): EnginePublicApi['readDynamicsAnalysis'] {
	let activity: Activity | null = null;
	let sequence = 0;
	return (scope, targetId, effectId) => {
		const edit = active();
		const effect = edit && projectRackEffect(edit.project, scope, targetId, effectId);
		if (!edit || !effect || !isTracktionDynamicsAnalysisType(effect.type) || effect.enabled === false || effect.bypassed === true) {
			activity = null;
			return null;
		}
		const rackId = tracktionRackEffectId(scope, targetId, effectId);
		const key = edit.sessionId + rackId;
		if (activity?.key !== key) activity = { key, reading: null, sourceSequence: 0, pending: false, nextRead: 0 };
		const current = activity;
		const now = performance.now();
		if (!current.pending && now >= current.nextRead) {
			current.pending = true;
			current.nextRead = now + 32;
			void bridge.request({ kind: 'readDynamicsAnalysis', sessionId: edit.sessionId, rackId }).then(value => {
				const reading = readTracktionDynamicsAnalysis(value);
				if (reading && (reading.sequence === current.sourceSequence || reading.effectType !== effect.type)) return;
				current.sourceSequence = reading?.sequence ?? 0;
				current.reading = reading ? { ...reading, sequence: ++sequence } : null;
			}).catch(() => { current.reading = null; }).finally(() => { current.pending = false; });
		}
		return current.reading;
	};
}
