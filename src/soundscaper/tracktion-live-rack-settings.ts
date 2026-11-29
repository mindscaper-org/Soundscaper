/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionLiveEdit } from './tracktion-editor-edit.ts';
import { canUpdateTracktionRackSettings, isTracktionRackSettingsType, readTracktionRackSettings,
	tracktionRackPluginTypes, type TracktionRackSettingsCommand } from './tracktion-rack-settings-contract.ts';

const effectTypes = new Map(Object.entries(tracktionRackPluginTypes).map(([effect, plugin]): [string, string] => [plugin, effect]));
// Match the opening tag only. Comparing the remaining XML also checks any automation body.
const insertPattern = new RegExp(`(<PLUGIN type="(${[...effectTypes.keys()].join('|')})" [^<>]*?soundscaperRackId="([a-f0-9]{64})")([^<>]+?)\\/?>`, 'gu');
const attributePattern = / ([a-zA-Z][a-zA-Z0-9]*)="([^"]+)"/gu;

function parseSettings(attrs: string) {
	return Object.fromEntries(Array.from(attrs.matchAll(attributePattern), match => [match[1], Number(match[2])]));
}

export function tracktionLiveRackSettings(current: TracktionLiveEdit, next: TracktionLiveEdit, sampleRate?: number): TracktionRackSettingsCommand | null {
	if (current.mediaKey !== next.mediaKey || current.xml === next.xml) return null;
	const previous = new Map(Array.from(current.xml.matchAll(insertPattern), match => [match[3], match] as const));
	for (const proposed of next.xml.matchAll(insertPattern)) {
		const [tag, identity, plugin, rackId, attrs] = proposed;
		const before = previous.get(rackId);
		if (!before || before[0] === tag) continue;
		if (!rackId || !attrs || identity !== before[1] || before.index === undefined || proposed.index === undefined
			|| current.xml.slice(0, before.index) !== next.xml.slice(0, proposed.index)
			|| current.xml.slice(before.index + before[0].length) !== next.xml.slice(proposed.index + tag.length)) return null;
		const effectType = plugin === undefined ? undefined : effectTypes.get(plugin);
		if (!isTracktionRackSettingsType(effectType)) return null;
		const settings = readTracktionRackSettings(effectType, parseSettings(attrs));
		const oldSettings = readTracktionRackSettings(effectType, parseSettings(before[4]!));
		if (!canUpdateTracktionRackSettings(effectType, oldSettings, settings, sampleRate)) return null;
		return { kind: 'setRackEffectSettings', rackId, effectType, settings };
	}
	return null;
}
