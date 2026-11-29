/* SPDX-License-Identifier: AGPL-3.0-only */

import { isParametricEqType, projectEffectRacks } from '../common/editor/engine/project-effects.ts';
import type { EngineProject } from '../common/editor/engine/types.ts';
import type { TracktionLiveEdit } from './tracktion-editor-edit.ts';
import { tracktionParametricEqId, tracktionParametricEqSettings, type TracktionEqControl } from './tracktion-parametric-eq-contract.ts';

const insertPattern = /<PLUGIN type="soundscaperParametricEq" ([^<>]*?soundscaperEqId="([a-f0-9]{64})"[^<>]*?) outputGain="[^"]+"(?:\/>|>\n(?:<PEQBAND [^<>]*\/>)+\n<\/PLUGIN>)/gu;

export function tracktionLiveParametricEq(current: TracktionLiveEdit, next: TracktionLiveEdit, project: EngineProject): TracktionEqControl | null {
	if (current.mediaKey !== next.mediaKey) return null;
	const previous = new Map(Array.from(current.xml.matchAll(insertPattern), match => [match[2], match] as const));
	for (const changed of next.xml.matchAll(insertPattern)) {
		const key = changed[2]!;
		const original = previous.get(key);
		if (!original || original[0] === changed[0]) continue;
		if (original[1] !== changed[1] || original.index === undefined || changed.index === undefined
			|| current.xml.slice(0, original.index) !== next.xml.slice(0, changed.index)
			|| current.xml.slice(original.index + original[0].length) !== next.xml.slice(changed.index + changed[0].length)) return null;
		for (const rack of projectEffectRacks(project)) {
			for (const effect of rack.effects) {
				if (!isParametricEqType(effect.type) || typeof effect.id !== 'string'
					|| tracktionParametricEqId(rack.scope, rack.targetId, effect.id) !== key) continue;
				return { kind: 'setParametricEq', eqId: key, settings: tracktionParametricEqSettings(effect.params ?? {}, effect.id), immediate: false };
			}
		}
		return null;
	}
	return null;
}
