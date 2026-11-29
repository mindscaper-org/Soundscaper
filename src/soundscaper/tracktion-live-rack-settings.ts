/* SPDX-License-Identifier: AGPL-3.0-only */

import type { TracktionLiveEdit } from './tracktion-editor-edit.ts';
import { readTracktionRackSettings, type TracktionRackSettingsCommand } from './tracktion-rack-settings-contract.ts';

const insertPattern = /<PLUGIN type="(soundscaperGate|soundscaperBassTreble)" [^<>]*?soundscaperRackId="([a-f0-9]{64})"([^<>]*?)\/>/gu;
const settingsPattern = / (threshold|attack|hold|release|rangeDb|gateFrequency|stereoLink|bassDb|trebleDb|volumeDb)="([^"]+)"/gu;

export function tracktionLiveRackSettings(current: TracktionLiveEdit, next: TracktionLiveEdit): TracktionRackSettingsCommand | null {
	if (current.mediaKey !== next.mediaKey || current.xml === next.xml) return null;
	const previous = new Map(Array.from(current.xml.matchAll(insertPattern), match => [match[2], match] as const));
	for (const proposed of next.xml.matchAll(insertPattern)) {
		const [tag, type, rackId, attrs] = proposed;
		const before = previous.get(rackId);
		if (!before || before[0] === tag) continue;
		// Keep the running processor only for changes to its settings, with the same latency and clip tail.
		if (!rackId || !attrs || before.index === undefined || proposed.index === undefined
			|| before[0].replace(settingsPattern, '') !== tag.replace(settingsPattern, '')
			|| current.xml.slice(0, before.index) !== next.xml.slice(0, proposed.index)
			|| current.xml.slice(before.index + before[0].length) !== next.xml.slice(proposed.index + tag.length)) return null;
		const effectType = type === 'soundscaperGate' ? 'noise-gate' : 'audacity-bass-treble';
		const settings = Object.fromEntries(Array.from(attrs.matchAll(settingsPattern), match => [match[1], Number(match[2])]));
		if (effectType === 'noise-gate') settings.lookahead = Number(/ lookahead="([^"]+)"/u.exec(attrs)?.[1]);
		return { kind: 'setRackEffectSettings', rackId, effectType, settings: readTracktionRackSettings(effectType, settings) };
	}
	return null;
}
