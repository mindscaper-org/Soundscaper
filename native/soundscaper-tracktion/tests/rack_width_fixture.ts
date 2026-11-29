/* SPDX-License-Identifier: AGPL-3.0-only */

import { createSoundscaperProject } from '../../../src/soundscaper/editor-project.ts';
import { implicitRoutingProject, implicitRoutingStep } from './implicit_routing_fixture.ts';

export const rackWidthCases = [
	{ effect: 'delay', route: 'send', before: [0, -.03125], after: [0, -.015625] },
	{ effect: 'delay', route: 'mono-pre-fader', before: [.125, .125], after: [.0625, .0625] },
	{ effect: 'delay', route: 'nested-send', before: [-.015625, 0], after: [-.0078125, 0] },
	{ effect: 'lowpass-filter', route: 'assignment', before: [0, .0625], after: [0, .03125] },
	{ effect: 'lowpass-filter', route: 'mono-pre-fader', before: [.125, 0], after: [.0625, 0] },
	{ effect: 'gate', route: 'mono-master', before: [.03125, .03125], after: [.00015625, .00015625] },
	{ effect: 'gate', route: 'mono-pre-fader', before: [.125, 0], after: [.0625, 0] },
] as const;

export const rackWidthProbeFrames = [implicitRoutingStep - 3_000, implicitRoutingStep + 12_000] as const;

export function rackWidthProject({ effect, route }: typeof rackWidthCases[number]) {
	const { project: base, source } = implicitRoutingProject(route);
	const rack = [{ id: 'width', type: effect, enabled: true,
		params: effect === 'delay' ? { time: .01, feedback: 0, mix: .5 }
			: effect === 'gate' ? { threshold: route === 'mono-master' ? -20 : -30, attack: 0, release: .01, hold: 0, rangeDb: -40 }
				: { frequency: 2_000, rolloff: 12 } }];
	const withRack = <T extends { readonly id: string }>(strip: T) => strip.id === 'bus' ? { ...strip, effects: rack } : strip;
	const project = createSoundscaperProject({ ...base, id: `rack-width-${effect}-${route}`,
		master: route === 'mono-master' ? { ...base.master, effects: rack } : base.master,
		mixer: { ...base.mixer, groups: base.mixer.groups.map(withRack), sends: base.mixer.sends.map(withRack) },
	});
	return { project, source, samples: source.channelCount === 1 ? [.125] : [.0625, -.125] };
}
