/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { JSDOM } from 'jsdom';
import { createEffect } from '../src/common/editor/effects.js';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import SoundscaperRoutingGraphView, { type SoundscaperRoutingGraphCommit } from '../src/common/editor/ui/workspace/SoundscaperRoutingGraphView.tsx';
import { SOUNDSCAPER_ROUTING_GRAPH_COPY } from '../src/common/editor/ui/workspace/soundscaper-routing-graph-copy.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { restoreTestProperty } from './helpers/test-property-override.ts';

const gate = createEffect('gate', { id: 'target-gate' });
const programme = createAudioTrack({ id: 'program', name: 'Program', effectsActive: true, effects: [gate] });
const detector = createAudioTrack({ id: 'detector', name: 'Detector' });
const base = createSoundscaperProject({ id: 'routing-rewire-native-form', tracks: [programme, detector] });
const send = { id: 'echo', name: 'Echo', color: '', gain: 1, pan: 0, mute: false, solo: false, collapsed: false,
	effectsActive: true, effects: [], channelCount: 2 };
const source = { kind: 'track', id: detector.id } as const;
const sidechain = { kind: 'effect-sidechain', strip: { kind: 'track', id: programme.id }, effectId: gate.id } as const;
const master = { kind: 'master' } as const;
const echo = { kind: 'mixer-node', id: send.id } as const;

interface Case {
	readonly name: string;
	readonly kind: MixerEdgeV21['kind'];
	readonly from: MixerEdgeV21['destination'];
	readonly to: MixerEdgeV21['destination'];
	readonly source?: MixerEdgeV21['source'];
	readonly kindChoice?: MixerEdgeV21['kind'];
	readonly position?: MixerEdgeV21['position'];
	readonly authoredEnabled?: boolean;
	readonly enabled?: boolean;
	readonly expectedKind?: MixerEdgeV21['kind'];
	readonly rejection?: RegExp;
}

const scenarios: readonly Case[] = [
	{ name: 'a sidechain rewired to a send', kind: 'sidechain', from: sidechain, to: echo, expectedKind: 'send' },
	{ name: 'a sidechain rewired to Master', kind: 'sidechain', from: sidechain, to: master, expectedKind: 'assignment' },
	{ name: 'a send rewired to Master', kind: 'send', from: echo, to: master, expectedKind: 'assignment' },
	{ name: 'a regular route rewired to an effect sidechain', kind: 'assignment', from: master, to: sidechain, expectedKind: 'sidechain' },
	{ name: 'a compatible authored assignment rewired to a send strip', kind: 'assignment', from: master, to: echo, expectedKind: 'assignment' },
	{ name: 'a same-kind metadata edit', kind: 'send', from: echo, to: echo, position: 'post-fader', expectedKind: 'send' },
	{ name: 'an explicit send kind to Master', kind: 'assignment', from: echo, to: master, kindChoice: 'send',
		rejection: /mixer send edge .* must target a mixer node/u },
	{ name: 'a routing cycle', kind: 'send', from: echo, to: echo, source: master, rejection: /routing cycle/u },
	{ name: 'a rewire that disables the feedback connection in the same edit', kind: 'send', from: echo, to: echo,
		source: master, enabled: false, expectedKind: 'send' },
	{ name: 'a rewire that enables the feedback connection in the same edit', kind: 'send', from: echo, to: echo,
		source: master, authoredEnabled: false, enabled: true, rejection: /routing cycle/u },
];

for (const scenario of scenarios) test(`the routing inspector handles ${scenario.name}`, async context => {
	const authored: MixerEdgeV21 = { id: 'retained-edge', kind: scenario.kind, source, destination: scenario.from,
		position: 'pre-fader', level: .5, enabled: scenario.authoredEnabled ?? true, channelMap: [1, 0] };
	const returnEdge: MixerEdgeV21 = { id: 'echo-master', kind: 'assignment', source: echo, destination: master,
		position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] };
	const project = createSoundscaperProject({ ...base,
		mixer: { ...base.mixer, sends: [send], edges: [...base.mixer.edges, returnEdge, authored] },
		automationLanes: [{ id: 'route-level', timebase: 'absolute-samples',
			address: { kind: 'edge', edgeId: authored.id, parameterId: 'level' },
			points: [{ id: 'first-point', position: 0, value: .4 }], segments: [],
		}],
	});
	assert.equal(project.automationLanes.length, 1);
	const dom = new JSDOM('<div id="editor"></div>', { pretendToBeVisual: true });
	const old = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, FormData: dom.window.FormData,
		Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
		requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
		React, IS_REACT_ACT_ENVIRONMENT: true })) {
		old.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(dom.window.document.getElementById('editor')!);
	context.after(async () => {
		await act(async () => root.unmount());
		dom.window.close();
		for (const [key, descriptor] of old) {
			restoreTestProperty(globalThis, key, descriptor);
		}
	});
	const commits: SoundscaperRoutingGraphCommit[] = [];
	let saved = project;
	await act(async () => root.render(<SoundscaperRoutingGraphView project={project} graph={project.mixer} disabled={false}
		copy={SOUNDSCAPER_ROUTING_GRAPH_COPY} dismissLabel="Close" onCommit={commit => {
			saved = applySoundscaperProjectCommand(saved, { type: 'mixer-graph/set', expected: { ...saved.mixer }, mixer: { ...commit.graph } });
			commits.push(commit);
		}} />));
	const edge = dom.window.document.querySelector<HTMLButtonElement>('[data-routing-edge="retained-edge"]');
	assert.ok(edge);
	await act(async () => edge.click());
	const form = dom.window.document.querySelector<HTMLFormElement>('[data-routing-inspector="edge"] form');
	assert.ok(form);
	const choose = (name: string, value: string) => {
		const select = form.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
		assert.ok(select);
		select.value = value;
		select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
		assert.equal(select.value, value);
	};
	await act(async () => {
		choose('destination', JSON.stringify(scenario.to));
		if (scenario.kindChoice) choose('kind', scenario.kindChoice);
		if (scenario.source) choose('source', JSON.stringify(scenario.source));
		if (scenario.position) choose('position', scenario.position);
		if (scenario.enabled !== undefined) {
			const enabled = form.querySelector<HTMLInputElement>('input[name="enabled"]');
			assert.ok(enabled);
			if (enabled.checked !== scenario.enabled) enabled.click();
			assert.equal(enabled.checked, scenario.enabled);
		}
	});
	assert.equal(new dom.window.FormData(form).get('kind'), scenario.kindChoice ?? (scenario.kind === 'sidechain' ? null : scenario.kind));
	await act(async () => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
	const alert = dom.window.document.querySelector('[data-routing-graph-toasts] [role="alert"]');
	if (scenario.rejection) {
		assert.equal(commits.length, 0);
		assert.match(alert?.textContent ?? '', scenario.rejection);
		assert.equal(saved, project);
		return;
	}
	const rewired = scenario.source !== undefined || scenario.from !== scenario.to;
	assert.match(alert?.textContent ?? '', rewired ? /Connection rewired/u : /Routing graph updated/u);
	assert.equal(commits.length, 1);
	assert.equal(commits[0]?.kind, rewired ? 'edge-rewire' : 'edge-update');
	assert.deepEqual(saved.mixer.edges.find(candidate => candidate.id === authored.id), {
		...authored, source: scenario.source ?? authored.source, destination: scenario.to, kind: scenario.expectedKind,
		position: scenario.position ?? authored.position, enabled: scenario.enabled ?? authored.enabled,
		channelMap: rewired ? [0, 1] : authored.channelMap,
	});
	assert.deepEqual(saved.automationLanes, project.automationLanes);
});
