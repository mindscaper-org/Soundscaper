/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EnginePublicApi } from '../common/editor/engine/public-api.ts';
import { projectRackEffect } from '../common/editor/engine/project-effects.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { TracktionProjectBridge } from './tracktion-project-contract.ts';
import { canUpdateTracktionRackSettings, isTracktionRackSettingsType, tracktionRackEffectId, tracktionRackSettings } from './tracktion-rack-settings-contract.ts';

type ConfigureRackEffect = EnginePublicApi['configureRackEffect'];
type ActiveEdit = Readonly<{ project: EngineProject; sessionId: string }>;

export function createTracktionRackSettingsControl(engine: Pick<EnginePublicApi, 'configureRackEffect'>, bridge: TracktionProjectBridge,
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
		if (!canUpdateTracktionRackSettings(effectType, previous, settings)) return false;
		const rackId = tracktionRackEffectId(scope, targetId, effectId);
		void bridge.request({ kind: 'setRackEffectSettings', sessionId: current.sessionId, rackId, effectType, settings }).catch(console.error);
		return ++revision;
	};
}
