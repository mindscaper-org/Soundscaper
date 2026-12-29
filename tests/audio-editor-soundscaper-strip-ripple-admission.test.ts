/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('ripple with only strip automation avoids indexing unrelated mixer routes', context => {
	const source = createAudioSource({ id: 'voice-source', sampleRate: 48_000, frameCount: 48, channelCount: 1 });
	const later = createAudioClip({ id: 'later', sourceId: source.id, timelineStartFrame: 96, durationFrames: 48 });
	const project = createSoundscaperProject({
		id: 'strip-ripple', sources: [source], clips: [later],
		tracks: [createAudioTrack({ id: 'voice', clipIds: [later.id] }),
			...createFixtureArray(95, (index) => createAudioTrack({ id: `unrelated-${index}` }))],
		automationLanes: ['voice', 'master'].map(owner => ({ id: `${owner}-gain`, timebase: 'absolute-samples',
			address: { kind: 'strip', strip: owner === 'master' ? { kind: 'master' } : { kind: 'track', id: owner }, parameterId: 'gain' },
			points: [{ id: `${owner}-first`, position: 0, value: 1 }, { id: `${owner}-end`, position: 96, value: 0.25 }],
			segments: [{ kind: 'linear' }],
		})),
	});
	const set = Map.prototype.set;
	let routeIndexes = 0;
	const measured = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
		if (typeof key === 'string' && key.startsWith('assignment:track:') && typeof value === 'string'
			&& new Error().stack?.includes('at preserveAutomationLanesAfterInheritedCommand')) ++routeIndexes;
		return set.call(this, key, value);
	});
	let after: ReturnType<typeof applySoundscaperProjectCommand>;
	try {
		after = applySoundscaperProjectCommand(project, { type: 'range/ripple-delete', trackIds: ['voice'],
			startFrame: 0, endFrame: 48, annotationRippleOperations: [],
		});
	} finally { measured.mock.restore(); }
	assert.equal(routeIndexes, 0);
	assert.equal(after.clips[0]?.timelineStartFrame, 48);
	assert.equal(after.automationLanes[0]?.points.at(-1)?.position, 48);
	assert.deepEqual(after.automationLanes[1], project.automationLanes[1]);
});
