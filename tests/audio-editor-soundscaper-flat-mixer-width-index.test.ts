/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';

void test('flat import admits width records once while preserving their first exact match', () => {
	const groups = Array.from({ length: 12 }, (_, index) => ({ id: `group-${String(index)}` }));
	const sends = Array.from({ length: 12 }, (_, index) => ({ id: `send-${String(index)}` }));
	const decoded = createAudioEditorProjectV17({
		tracks: [createAudioTrack({ id: 'voice' })],
		mixer: { groups, sends, routes: { voice: { groupId: 'group-0', sends: { 'send-11': 0.3 } } } },
	});
	let firstWidthIdReads = 0;
	const first = new Proxy({ id: 'send-11', channelCount: 1 }, {
		get(target, key, receiver) {
			if (key === 'id') firstWidthIdReads += 1;
			return Reflect.get(target, key, receiver);
		},
	});
	const imported = importSoundscaperAudacityProject(decoded, {
		stripChannelCounts: [first, ...groups.map(({ id }) => ({ id, channelCount: 1 })), { id: 'send-11', channelCount: 2 }],
		sendTaps: [],
	});
	assert.equal(imported.mixer.groups.length, 12);
	assert.ok(imported.mixer.groups.every(bus => bus.channelCount === 1));
	assert.equal(imported.mixer.sends.at(-1)?.channelCount, 1);
	assert.deepEqual(imported.mixer.edges.find(edge => edge.kind === 'send' && edge.source.kind === 'track')?.channelMap, [0]);
	assert.equal(firstWidthIdReads, 1, 'the first width record should be indexed once');
});
