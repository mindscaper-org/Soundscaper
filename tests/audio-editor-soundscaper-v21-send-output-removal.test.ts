/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const ALTERNATE = { id: 'alternate', name: 'Alternate mix', role: 'auxiliary', channelCount: 3 } as const;
const SEND_ROUTE: MixerEdgeV21 = {
	id: 'headphones-to-alternate', kind: 'assignment', source: { kind: 'mixer-node', id: 'headphones' },
	destination: { kind: 'output', id: ALTERNATE.id }, position: 'post-fader', level: 0.7, enabled: true,
	channelMap: [1, 0, -1],
};

for (const remaining of ['none', 'disabled', 'enabled'] as const) {
	const routing = remaining === 'none' ? 'without another route' : `with the other route ${remaining}`;
	test(`removing a Send keeps the Alternate output ${routing}`, () => {
		const project = createSoundscaperProject({ id: 'send-output', tracks: [
			{ id: 'voice', name: 'Voice', clipIds: [] }, { id: 'guitar', name: 'Guitar', clipIds: [] },
		] });
		const withSend = applySoundscaperProjectCommand(project, { type: 'batch', commands: [
			{ type: 'mixer/bus-add', busType: 'send', bus: { id: 'headphones', name: 'Headphones' } },
			{ type: 'mixer/route-update', trackId: 'voice', changes: { sends: { headphones: 0.6 } } },
		] });
		const guitarRoute: MixerEdgeV21 = { ...SEND_ROUTE, id: 'guitar-to-alternate', source: { kind: 'track', id: 'guitar' },
			position: 'pre-fader', level: 0.4, enabled: remaining === 'enabled' };
		const retainedEdges = remaining === 'none' ? project.mixer.edges : [...project.mixer.edges, guitarRoute];
		const sendInputs = withSend.mixer.edges.filter(edge => edge.kind === 'send');
		const routed = applySoundscaperProjectCommand(withSend, { type: 'mixer-graph/set', expected: { ...withSend.mixer },
			mixer: { ...withSend.mixer, outputs: [...withSend.mixer.outputs, ALTERNATE],
				edges: [...retainedEdges, ...sendInputs, SEND_ROUTE] } });
		const before = structuredClone(routed);
		const removed = applySoundscaperProjectCommand(routed, { type: 'mixer/bus-remove', busType: 'send', busId: 'headphones' });

		assert.deepEqual(removed.mixer.sends, []);
		assert.deepEqual(removed.mixer.outputs, routed.mixer.outputs);
		assert.deepEqual(removed.mixer.edges.slice(0, retainedEdges.length), retainedEdges);
		const alternate = removed.mixer.edges.filter(edge => edge.enabled
			&& edge.destination.kind === 'output' && edge.destination.id === ALTERNATE.id);
		assert.equal(alternate.length, 1);
		if (remaining === 'enabled') {
			assert.deepEqual(alternate, [guitarRoute]);
			assert.equal(removed.mixer.edges.length, retainedEdges.length);
		} else {
			assert.deepEqual(alternate[0]?.source, { kind: 'master' });
			assert.deepEqual(alternate[0]?.channelMap, [-1, -1, -1]);
			assert.equal(removed.mixer.edges.length, retainedEdges.length + 1);
		}
		assert.deepEqual(routed, before);
	});
}
