/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';

for (const kind of ['group', 'send'] as const) {
	test(`decoded ${kind} buses and their authored track edges survive baseline import`, () => {
		const source = createAudioSource({ id: 'recording', frameCount: 48_000, channelCount: 1 });
		const clip = createAudioClip({ id: 'clip', sourceId: source.id, durationFrames: 48_000 });
		const bus = { id: 'bus', name: 'Authored bus', gain: 0.5, pan: -0.25, mute: false, solo: false };
		const decoded = createAudioEditorProjectV17({ sources: [source], clips: [clip],
			tracks: [createAudioTrack({ id: 'voice', clipIds: [clip.id] })],
			mixer: { groups: kind === 'group' ? [bus] : [], sends: kind === 'send' ? [bus] : [],
				routes: { voice: { groupId: kind === 'group' ? bus.id : null, sends: kind === 'send' ? { bus: 0.3 } : {} } } },
		});
		const original = structuredClone(decoded);
		const imported = importSoundscaperAudacityProject(decoded);
		const buses = kind === 'group' ? imported.mixer.groups : imported.mixer.sends;
		assert.equal(buses.length, 1);
		assert.deepEqual([buses[0]!.id, buses[0]!.name, buses[0]!.gain, buses[0]!.pan], ['bus', 'Authored bus', 0.5, -0.25]);
		const edge = imported.mixer.edges.find(value => value.source.kind === 'track'
			&& value.source.id === 'voice' && value.destination.kind === 'mixer-node');
		assert.ok(edge);
		assert.equal(edge.kind, kind === 'group' ? 'assignment' : 'send');
		assert.deepEqual(edge.destination, { kind: 'mixer-node', id: 'bus' });
		assert.equal(edge.level, kind === 'group' ? 1 : 0.3);
		assert.deepEqual(edge.channelMap, [0, 0]);
		assert.ok(imported.mixer.edges.some(value => value.source.kind === 'mixer-node'
			&& value.source.id === 'bus' && value.destination.kind === 'master'));
		assert.deepEqual(decoded, original);
	});
}

test('a folder-owned bus retains its decoded fader and uses one existing folder identity', () => {
	const decoded = createAudioEditorProjectV17({
		tracks: [createAudioTrack({ id: 'voice' })], trackFolders: [{ id: 'folder', name: 'Band' }],
		sequences: [{ id: 'main-sequence', trackNodes: [
			{ kind: 'folder', id: 'folder', parentFolderId: null }, { kind: 'track', id: 'voice', parentFolderId: 'folder' },
		] }],
		mixer: { groups: [{ id: 'folder', name: 'Band', gain: 0.7, pan: 0, mute: false, solo: false }], sends: [],
			routes: { voice: { groupId: 'folder', sends: {} } } },
	});
	const imported = importSoundscaperAudacityProject(decoded);
	assert.deepEqual(imported.mixer.groups.map(bus => [bus.id, bus.gain]), [['folder', 0.7]]);
	assert.deepEqual(imported.trackFolders.map(folder => folder.id), ['folder']);
	assert.deepEqual(imported.mixer.edges.find(value => value.source.kind === 'track'
		&& value.source.id === 'voice')?.destination, { kind: 'mixer-node', id: 'folder' });
});

test('flat import context preserves bus widths, assignments and separate send taps', () => {
	const decoded = createAudioEditorProjectV17({
		tracks: [createAudioTrack({ id: 'voice' })],
		mixer: {
			groups: [{ id: 'dialogue', name: 'Dialogue' }, { id: 'mix', name: 'Mix' }],
			sends: [{ id: 'reverb', name: 'Reverb' }],
			routes: { voice: { groupId: 'dialogue', sends: { reverb: 0.3 } } },
		},
	});
	const original = structuredClone(decoded);
	const imported = importSoundscaperAudacityProject(decoded, {
		stripChannelCounts: [{ id: 'dialogue', channelCount: 1 }, { id: 'reverb', channelCount: 1 }],
		nodeRoutes: [
			{ busId: 'dialogue', groupId: 'mix', sends: [{ sendId: 'reverb', level: 0.5, position: 'post-fader' }] },
			{ busId: 'reverb', groupId: null, sends: [] },
		],
		sendTaps: [
			{ trackId: 'voice', sendId: 'reverb', level: 0.15, position: 'pre-fader' },
			{ trackId: 'voice', sendId: 'reverb', level: 0.3, position: 'post-fader' },
		],
	});
	assert.equal(imported.mixer.groups.find(({ id }) => id === 'dialogue')?.channelCount, 1);
	assert.equal(imported.mixer.sends.find(({ id }) => id === 'reverb')?.channelCount, 1);
	const assignments = imported.mixer.edges.filter(({ kind, source }) => kind === 'assignment' && source.kind === 'mixer-node');
	const dialogueAssignment = assignments.find(({ source }) => 'id' in source && source.id === 'dialogue');
	assert.deepEqual(dialogueAssignment?.destination, { kind: 'mixer-node', id: 'mix' });
	assert.deepEqual(dialogueAssignment?.channelMap, [0, 0]);
	const sendAssignment = assignments.find(({ source }) => 'id' in source && source.id === 'reverb');
	assert.deepEqual(sendAssignment?.destination, { kind: 'master' });
	assert.deepEqual(sendAssignment?.channelMap, [0, 0]);
	const sends = imported.mixer.edges.filter(({ kind }) => kind === 'send');
	assert.deepEqual(sends.map(({ source, destination, position, level }) => [source, destination, position, level]), [
		[{ kind: 'mixer-node', id: 'dialogue' }, { kind: 'mixer-node', id: 'reverb' }, 'post-fader', 0.5],
		[{ kind: 'track', id: 'voice' }, { kind: 'mixer-node', id: 'reverb' }, 'pre-fader', 0.15],
		[{ kind: 'track', id: 'voice' }, { kind: 'mixer-node', id: 'reverb' }, 'post-fader', 0.3],
	]);
	const tapOnly = importSoundscaperAudacityProject(decoded, {
		sendTaps: [{ trackId: 'voice', sendId: 'reverb', position: 'pre-fader' }],
	});
	assert.deepEqual(tapOnly.mixer.edges.filter(({ kind }) => kind === 'send').map(({ position, level }) => [position, level]),
		[['pre-fader', 0.3]]);
	assert.deepEqual(decoded, original);
});

for (const includeAutomation of [false, true]) test(`mixed flat import sends preserve legacy taps${includeAutomation ? ' and their authored edge addresses' : ''}`, () => {
	const decoded = createAudioEditorProjectV17({
		tracks: [createAudioTrack({ id: 'voice' }), createAudioTrack({ id: 'music' })],
		mixer: { groups: [], sends: [{ id: 'reverb' }, { id: 'delay' }], routes: {
			voice: { groupId: null, sends: { reverb: 0.3, delay: 0.6 } },
			music: { groupId: null, sends: { reverb: 0.2 } },
		} },
	});
	const imported = importSoundscaperAudacityProject(decoded, {
		sendTaps: [
			{ trackId: 'voice', sendId: 'reverb', position: 'pre-fader' },
			{ trackId: 'voice', sendId: 'delay', position: 'pre-fader', level: 0.4 },
			{ trackId: 'music', sendId: 'reverb', position: 'pre-fader' },
		],
		...(includeAutomation ? { automationLanes: [{
			id: 'delay-gain', address: { kind: 'edge', edgeId: 'imported-track-send:1', parameterId: 'level' },
			timebase: 'absolute-samples', points: [{ id: 'delay-gain-start', position: 0, value: 0.1 }], segments: [],
		}] } : {}),
	});
	assert.deepEqual(imported.mixer.edges.flatMap(edge => edge.kind === 'send' && edge.source.kind === 'track'
		&& edge.destination.kind === 'mixer-node' ? [[edge.source.id, edge.destination.id, edge.position, edge.level]] : []), [
		['voice', 'reverb', 'pre-fader', 0.3], ['music', 'reverb', 'pre-fader', 0.2], ['voice', 'delay', 'pre-fader', 0.4],
	]);
	if (includeAutomation) {
		const edge = imported.mixer.edges.find(({ id }) => id === 'imported-track-send:1');
		assert.deepEqual(edge?.destination, { kind: 'mixer-node', id: 'delay' });
		assert.equal(imported.automationLanes[0]?.points[0]?.value, 0.1);
	}
});
