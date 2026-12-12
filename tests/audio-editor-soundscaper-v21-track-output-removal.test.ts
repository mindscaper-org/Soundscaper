/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import type { MixerEdgeV21 } from '../src/common/editor/mixer-graph-v21.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

const ALTERNATE_OUTPUT = { id: 'alternate', name: 'Alternate mix', role: 'auxiliary', channelCount: 3 } as const;
const VOICE_ROUTE: MixerEdgeV21 = {
	id: 'direct-voice', kind: 'assignment', source: { kind: 'track', id: 'voice' },
	destination: { kind: 'output', id: ALTERNATE_OUTPUT.id }, position: 'pre-fader',
	level: 0.6, enabled: true, channelMap: [1, 0, -1],
};

for (const enabled of [false, true]) {
	test(`removing a track preserves its alternate output with an ${enabled ? 'enabled' : 'inactive'} remaining route`, () => {
		const project = createSoundscaperProject({ id: 'alternate-output', tracks: [
			{ id: 'voice', name: 'Voice', clipIds: [] }, { id: 'guitar', name: 'Guitar', clipIds: [] },
		] });
		const guitarRoute: MixerEdgeV21 = { ...VOICE_ROUTE, id: 'alternate-guitar',
			source: { kind: 'track', id: 'guitar' }, enabled, level: 0.4 };
		const routed = applySoundscaperProjectCommand(project, { type: 'mixer-graph/set', expected: { ...project.mixer },
			mixer: { ...project.mixer, outputs: [...project.mixer.outputs, ALTERNATE_OUTPUT],
				edges: [...project.mixer.edges, VOICE_ROUTE, guitarRoute] } });
		const before = structuredClone(routed);
		const removed = applySoundscaperProjectCommand(routed, { type: 'track/remove', trackId: 'voice' });

		assert.deepEqual(removed.tracks.map(({ id }) => id), ['guitar']);
		assert.deepEqual(removed.mixer.outputs, routed.mixer.outputs);
		assert.deepEqual(removed.mixer.edges.filter(edge => edge.id === guitarRoute.id), [guitarRoute]);
		assert.deepEqual(removed.mixer.edges.filter(edge => edge.destination.kind === 'output' && edge.destination.id === 'main'),
			project.mixer.edges.filter(edge => edge.destination.kind === 'output' && edge.destination.id === 'main'));
		const alternate = removed.mixer.edges.filter(edge => edge.enabled
			&& edge.destination.kind === 'output' && edge.destination.id === ALTERNATE_OUTPUT.id);
		assert.equal(alternate.length, 1);
		if (enabled) assert.deepEqual(alternate, [guitarRoute]);
		else {
			assert.deepEqual(alternate[0]?.source, { kind: 'master' });
			assert.deepEqual(alternate[0]?.channelMap, [-1, -1, -1]);
		}
		assert.deepEqual(routed, before);
	});
}
