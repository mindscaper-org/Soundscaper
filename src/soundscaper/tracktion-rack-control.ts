/* SPDX-License-Identifier: AGPL-3.0-only */

const controlRanges = {
	frequency: [.001, 1000], depth: [0, 100], phase: [-180, 180], waveform: [0, 4], decay: [0, .999],
} as const;

export type TracktionRackControl = keyof typeof controlRanges;
export type TracktionRackControlCommand = Readonly<{
	kind: 'setRackControl';
	pluginId: string;
	control: TracktionRackControl;
	value: number;
}>;

export function isTracktionRackControl(control: unknown): control is TracktionRackControl {
	return typeof control === 'string' && Object.hasOwn(controlRanges, control);
}

export function isTracktionRackControlValue(control: TracktionRackControl, value: unknown): value is number {
	const [minimum, maximum] = controlRanges[control];
	return typeof value === 'number' && value >= minimum && value <= maximum
		&& (control !== 'waveform' || Number.isInteger(value));
}

type EditSnapshot = Readonly<{ xml: string; mediaKey: string }>;
const supportedInserts = /<PLUGIN type="(soundscaperTremolo|delay)" id="([1-9][0-9]*)" [^<>]*\/>/gu;
const tremoloFields = [['frequency', 'frequency'], ['depth', 'depth'], ['phase', 'phase'], ['waveform', 'waveform']] as const;
const echoFields = [['decay', 'soundscaperDelayFeedback']] as const;

/** A single control can change while the projected Edit's graph stays in place. */
export function readTracktionLiveRackControl(current: EditSnapshot, next: EditSnapshot): TracktionRackControlCommand | null {
	if (current.mediaKey !== next.mediaKey || current.xml === next.xml) return null;
	const previous = new Map(Array.from(current.xml.matchAll(supportedInserts), match => [match[2], match] as const));
	for (const proposed of next.xml.matchAll(supportedInserts)) {
		const [tag, type, pluginId] = proposed;
		const before = previous.get(pluginId);
		if (!before || before[0] === tag || before[1] !== type || before.index === undefined || proposed.index === undefined) continue;
		const fields = type === 'soundscaperTremolo' ? tremoloFields
			: tag.includes(' soundscaperEcho="1"') ? echoFields : [];
		if (current.xml.slice(0, before.index) !== next.xml.slice(0, proposed.index)
			|| current.xml.slice(before.index + before[0].length) !== next.xml.slice(proposed.index + tag.length)) return null;
		for (const [control, attribute] of fields) {
			const property = new RegExp(` ${attribute}="([^"]+)"`, 'u');
			const oldValue = property.exec(before[0])?.[1];
			const value = Number(property.exec(tag)?.[1]);
			if (oldValue !== undefined && value !== Number(oldValue) && isTracktionRackControlValue(control, value)
				&& tag.replace(property, ` ${attribute}="${oldValue}"`) === before[0]) {
				return { kind: 'setRackControl', pluginId: pluginId!, control, value };
			}
		}
		return null;
	}
	return null;
}
