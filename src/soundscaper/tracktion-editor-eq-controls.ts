/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineEffectScope, EnginePublicApi } from '../common/editor/engine/public-api.ts';
import { isParametricEqType, projectRackEffect } from '../common/editor/engine/project-effects.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import { TRACKTION_EQ_SPECTRUM_SIZE, tracktionParametricEqId, tracktionParametricEqSettings, type TracktionEqSpectrum } from './tracktion-parametric-eq-contract.ts';
import type { TracktionProjectBridge } from './tracktion-project-contract.ts';

type Scope = Pick<EnginePublicApi, 'configureParametricEq' | 'auditionParametricEq' | 'readParametricEqSpectrum'>;
type ActiveEdit = Readonly<{ project: EngineProject; sessionId: string }>;
type Spectrum = {
	readonly key: string;
	reading: { sampleRate: number; bins: Float32Array } | null;
	nextRead: number;
	pending: boolean;
};
const binCount = TRACKTION_EQ_SPECTRUM_SIZE / 2;

export function createTracktionEditorEqControls(engine: Scope, bridge: TracktionProjectBridge, active: () => ActiveEdit | null): Scope {
	const configure = engine.configureParametricEq.bind(engine);
	const audition = engine.auditionParametricEq.bind(engine);
	const read = engine.readParametricEqSpectrum.bind(engine);
	let spectrum: Spectrum | null = null;
	let revision = 0;

	function target(scope: EngineEffectScope, targetId: unknown, effectId: string) {
		const current = active();
		if (!current) return null;
		const effect = projectRackEffect(current.project, scope, targetId, effectId);
		return isParametricEqType(effect?.type) && effect?.enabled !== false && effect?.bypassed !== true
			? { sessionId: current.sessionId, eqId: tracktionParametricEqId(scope, targetId, effectId) } : null;
	}

	return {
		configureParametricEq(scope, targetId, effectId, params, options) {
			const insert = target(scope, targetId, effectId);
			if (!insert) return configure(scope, targetId, effectId, params, options);
			const settings = tracktionParametricEqSettings(params, effectId);
			void bridge.request({ kind: 'setParametricEq', ...insert, settings, immediate: options?.transitionFrames === 0 }).catch(console.error);
			return ++revision;
		},
		auditionParametricEq(scope, targetId, effectId, bandId = null) {
			const insert = target(scope, targetId, effectId);
			if (!insert) return audition(scope, targetId, effectId, bandId);
			void bridge.request({ kind: 'auditionParametricEqBand', ...insert, bandId }).catch(console.error);
			return ++revision;
		},
		readParametricEqSpectrum(scope, targetId, effectId, which, output) {
			const insert = target(scope, targetId, effectId);
			if (!insert) {
				spectrum = null;
				return read(scope, targetId, effectId, which, output);
			}
			if (output.length !== binCount) throw new RangeError(`Parametric EQ spectrum buffers must contain ${binCount} bins.`);
			const key = insert.sessionId + insert.eqId;
			if (spectrum?.key !== key) spectrum = { key, pending: false, nextRead: 0, reading: null };
			const current = spectrum;
			const now = performance.now();
			if (!current.pending && now >= current.nextRead) {
				current.pending = true;
				current.nextRead = now + 100;
				void bridge.request({ kind: 'readParametricEqSpectrum', ...insert }).then(value => {
					current.reading = value ? decodeSpectrum(value) : null;
				}).catch(() => { current.reading = null; }).finally(() => { current.pending = false; });
			}
			const value = current.reading;
			if (!value) { output.fill(-Infinity); return null; }
			const start = which === 'input' ? 0 : binCount;
			output.set(value.bins.subarray(start, start + binCount));
			return { sampleRate: value.sampleRate, fftSize: TRACKTION_EQ_SPECTRUM_SIZE, frequencyBinCount: binCount,
				minDecibels: -120, maxDecibels: 0 };
		},
	};
}

function decodeSpectrum(value: TracktionEqSpectrum): NonNullable<Spectrum['reading']> {
	const raw = atob(value.bins);
	const bytes = new Uint8Array(raw.length);
	for (let index = 0; index < bytes.length; ++index) bytes[index] = raw.charCodeAt(index);
	return { sampleRate: value.sampleRate, bins: new Float32Array(bytes.buffer) };
}
