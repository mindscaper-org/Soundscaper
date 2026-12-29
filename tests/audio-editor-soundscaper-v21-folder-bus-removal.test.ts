/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import type { MixerEdgeV21, MixerOutputV21 } from '../src/common/editor/mixer-graph-v21.ts';
import {
	createAudioTrack,
} from '../src/common/editor/project-media-factory.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

/**
 * A removed folder takes its bus with it, on the production revisions too.
 *
 * A folder that contains audio owns a group bus, and the folder authority holds
 * that group's name, mute, solo, and existence — the mixer refuses to edit them
 * directly. The shared removal knows those identities and retires the bus with
 * the folder, because once the folder record is gone nothing can tell that bus
 * from one a user made.
 *
 * The V21 graph is rebuilt from the previous mixer after an inherited command,
 * since the command projects a V17-shaped mixer that cannot state V21 authority.
 * That rebuild also restored the bus the removal had just retired. The folder
 * reconciler then read it as an ordinary group, kept the track's assignment
 * pointing into it, and suppressed the fallback assignment to master — leaving
 * the track feeding a bus for a folder that no longer exists.
 */

const NOW = '2026-08-19T12:00:00.000Z';

test('removing a folder retires the bus it owned and the routes into it', () => {
	const foldered = applySoundscaperProjectCommand(project(), {
		type: 'batch',
		commands: [
			{ type: 'track-folder/add', folder: { id: 'stems', name: 'Stems' }, sequenceId: 'main-sequence' },
			{
				type: 'track-node/move', sequenceId: 'main-sequence',
				nodeId: 'voice', parentFolderId: 'stems', index: 0,
			},
		],
	} as never, { now: NOW });
	assert.deepEqual(foldered.mixer.groups.map(({ id }) => id), ['stems']);
	assert.ok(foldered.mixer.edges.some(({ id }) => id === 'assignment:track:voice:mixer-node:stems'));

	const removed = applySoundscaperProjectCommand(foldered, {
		type: 'track-folder/remove', folderId: 'stems', sequenceId: 'main-sequence',
		disposition: 'promote',
	} as never, { now: NOW });

	assert.deepEqual(removed.trackFolders, []);
	assert.deepEqual(removed.mixer.groups, [], 'the bus belonged to the folder that is gone');
	assert.deepEqual(
		removed.mixer.edges.map(({ id }) => id).sort(),
		[
			'assignment:master:output:main',
			'assignment:track:guitar:master',
			'assignment:track:voice:master',
		],
		'and the track reaches the mix directly again',
	);
});

test('removing one folder leaves another folder its bus', () => {
	const foldered = applySoundscaperProjectCommand(project(), {
		type: 'batch',
		commands: [
			{ type: 'track-folder/add', folder: { id: 'stems', name: 'Stems' }, sequenceId: 'main-sequence' },
			{ type: 'track-folder/add', folder: { id: 'music', name: 'Music' }, sequenceId: 'main-sequence' },
			{
				type: 'track-node/move', sequenceId: 'main-sequence',
				nodeId: 'voice', parentFolderId: 'stems', index: 0,
			},
			{
				type: 'track-node/move', sequenceId: 'main-sequence',
				nodeId: 'guitar', parentFolderId: 'music', index: 0,
			},
		],
	} as never, { now: NOW });
	assert.deepEqual(foldered.mixer.groups.map(({ id }) => id).sort(), ['music', 'stems']);

	const removed = applySoundscaperProjectCommand(foldered, {
		type: 'track-folder/remove', folderId: 'stems', sequenceId: 'main-sequence',
		disposition: 'promote',
	} as never, { now: NOW });

	assert.deepEqual(removed.mixer.groups.map(({ id }) => id), ['music']);
	assert.ok(removed.mixer.edges.some(({ id }) => id === 'assignment:track:guitar:mixer-node:music'));
});

test('dissolving a folder restores the output of an upstream user group', () => {
	const removed = dissolveStems(routeGuitarThroughStems());
	assert.deepEqual(removed.mixer.groups.map(({ id }) => id), ['guitar-bus']);
	assert.ok(removed.mixer.edges.some(({ id }) => id === 'assignment:track:guitar:mixer-node:guitar-bus'));
	assert.ok(removed.mixer.edges.some(edge => edge.source.kind === 'mixer-node' && edge.source.id === 'guitar-bus'
		&& edge.enabled && edge.destination.kind === 'master'));
});

test('moving out the last audio track restores routes without removing the empty folder', () => {
	const moved = applySoundscaperProjectCommand(routeGuitarThroughStems(), {
		type: 'track-node/move', sequenceId: 'main-sequence', nodeId: 'voice', parentFolderId: null, index: 0,
	}, { now: NOW });
	assert.deepEqual(moved.trackFolders.map(({ id }) => id), ['stems']);
	assert.deepEqual(moved.mixer.groups.map(({ id }) => id), ['guitar-bus']);
	assert.ok(moved.mixer.edges.some(({ id }) => id === 'assignment:track:guitar:mixer-node:guitar-bus'));
	assert.ok(moved.mixer.edges.some(({ id }) => id === 'assignment:mixer-node:guitar-bus:master'));
});

test('dissolving a folder retains its auxiliary output for the promoted audio', () => {
	const result = dissolveStems(routeStemsToAuxiliary());
	assert.deepEqual(result.mixer.outputs.map(({ id }) => id), ['main', 'stems-aux']);
	assert.deepEqual(result.mixer.edges.filter(edge => edge.enabled && edge.destination.kind === 'output'
		&& edge.destination.id === 'stems-aux').map(({ source }) => source), [{ kind: 'track', id: 'voice' }]);
	assert.ok(result.mixer.edges.some(({ id }) => id === 'assignment:track:voice:master'));
});

test('dissolving a folder retains its own contribution to a shared auxiliary output', () => {
	const foldered = routeStemsToAuxiliary();
	const guitar: MixerEdgeV21 = { id: 'guitar-to-aux', kind: 'assignment', source: { kind: 'track', id: 'guitar' },
		destination: { kind: 'output', id: 'stems-aux' }, position: 'pre-fader', level: 0.4, enabled: true, channelMap: [1, 0] };
	for (const directVoicePath of [false, true]) {
		const voice: MixerEdgeV21 = { ...guitar, id: 'voice-to-aux', source: { kind: 'track', id: 'voice' }, level: 0.7 };
		const directRoutes = directVoicePath ? [guitar, voice] : [guitar];
		const result = dissolveStems(replaceEdges(foldered, [...foldered.mixer.edges, ...directRoutes]));
		const routes = result.mixer.edges.filter(edge => edge.enabled && edge.destination.kind === 'output'
			&& edge.destination.id === 'stems-aux');
		assert.deepEqual(routes.map(({ source }) => source), [{ kind: 'track', id: 'guitar' }, { kind: 'track', id: 'voice' }]);
		assert.deepEqual(routes.slice(0, directRoutes.length), directRoutes);
	}
});

void test('dissolving a folder with many outputs visits only disconnected sources during repair', context => {
	const tracks = createFixtureArray(96, (index) => createAudioTrack({ id: `peer-${index}`, name: `Peer ${index}`, clipIds: [] }));
	const foldered = makeStemsFolder(project(tracks));
	const auxiliaries: MixerOutputV21[] = createFixtureArray(16, (index) => ({
		id: `aux-${index}`, name: `Aux ${index}`, role: 'auxiliary', channelCount: 2,
	}));
	const auxEdges: MixerEdgeV21[] = auxiliaries.map(({ id }) => ({
		id: `stems-to-${id}`, kind: 'assignment', source: { kind: 'mixer-node', id: 'stems' },
		destination: { kind: 'output', id }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1],
	}));
	const routed = applySoundscaperProjectCommand(foldered, {
		type: 'mixer-graph/set', expected: { ...foldered.mixer },
		mixer: { ...foldered.mixer, outputs: [...foldered.mixer.outputs, ...auxiliaries], edges: [...foldered.mixer.edges, ...auxEdges] },
	}, { now: NOW });
	const get = Map.prototype.get;
	let repairLookups = 0;
	const measured = context.mock.method(Map.prototype, 'get', function (this: Map<unknown, unknown>, key: unknown): unknown {
		const value: unknown = get.call(this, key);
		if (this.size === 1 && (get.call(this, 'track:voice') as { id?: unknown } | undefined)?.id === 'voice') ++repairLookups;
		return value;
	});
	const removed = (() => { try { return dissolveStems(routed); } finally { measured.mock.restore(); } })();
	assert.equal(repairLookups, auxiliaries.length + 1);
	assert.deepEqual(removed.mixer.edges.filter(edge => edge.destination.kind === 'output' && edge.destination.id.startsWith('aux-')),
		auxiliaries.map(({ id }) => ({ id: `assignment:track:voice:output:${id}`, kind: 'assignment', source: { kind: 'track', id: 'voice' },
			destination: { kind: 'output', id }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] })));
	const peerEdges = (edges: readonly MixerEdgeV21[]) => edges.filter(({ source }) => source.kind === 'track' && source.id.startsWith('peer-'));
	assert.deepEqual(peerEdges(removed.mixer.edges), peerEdges(routed.mixer.edges));
});

test('deleting a folder and its last auxiliary feeder leaves that output silent', () => {
	const result = applySoundscaperProjectCommand(routeStemsToAuxiliary(), {
		type: 'track-folder/remove', folderId: 'stems', disposition: 'delete-contents',
	}, { now: NOW });
	assert.deepEqual(result.mixer.outputs.map(({ id }) => id), ['main', 'stems-aux']);
	const routes = result.mixer.edges.filter(edge => edge.enabled && edge.destination.kind === 'output' && edge.destination.id === 'stems-aux');
	assert.equal(routes.length, 1);
	assert.deepEqual(routes[0]?.channelMap, [-1, -1]);
});

test('dissolving a folder repairs a downstream group without adding a parallel bypass', () => {
	const groupIds = ['guitar-bus', 'band-bus'];
	const grouped = applySoundscaperProjectCommand(makeStemsFolder(), {
		type: 'batch', commands: [
			...groupIds.map(id => ({ type: 'mixer/bus-add' as const, busType: 'group' as const, bus: { id, name: id } })),
			{ type: 'mixer/route-update', trackId: 'guitar', changes: { groupId: 'guitar-bus' } },
		],
	}, { now: NOW });
	const routed = replaceEdges(grouped, [...grouped.mixer.edges.map(edge => edge.source.kind === 'mixer-node'
		&& groupIds.includes(edge.source.id) && edge.destination.kind === 'master'
		? { ...edge, id: `${edge.source.id}-to-stems`, destination: { kind: 'mixer-node' as const, id: 'stems' } }
		: edge), {
		id: 'guitar-to-band', kind: 'assignment', source: { kind: 'mixer-node', id: 'guitar-bus' },
		destination: { kind: 'mixer-node', id: 'band-bus' }, position: 'post-fader', level: 1, enabled: true, channelMap: [],
	}]);
	const removed = dissolveStems(routed);
	assert.deepEqual(removed.mixer.edges.filter(edge => edge.source.kind === 'mixer-node' && edge.enabled)
		.map(({ id }) => id).sort(), ['assignment:mixer-node:band-bus:master', 'guitar-to-band']);
});

test('dissolving a folder reuses a disabled fallback instead of duplicating its ID', () => {
	const foldered = makeStemsFolder();
	const routed = replaceEdges(foldered, [...foldered.mixer.edges, {
		id: 'assignment:track:voice:master', kind: 'assignment', source: { kind: 'track', id: 'voice' },
		destination: { kind: 'master' }, position: 'post-fader', level: 0.6, enabled: false, channelMap: [1, 0],
	}]);
	const removed = dissolveStems(routed);
	const assignments = removed.mixer.edges.filter(({ id }) => id === 'assignment:track:voice:master');
	assert.equal(assignments.length, 1);
	assert.equal(assignments[0]?.enabled, true);
	assert.equal(assignments[0]?.level, 0.6);
	assert.deepEqual(assignments[0]?.channelMap, [1, 0]);
});

function makeStemsFolder(previous = project()) {
	return applySoundscaperProjectCommand(previous, {
		type: 'batch', commands: [
			{ type: 'track-folder/add', folder: { id: 'stems', name: 'Stems' }, sequenceId: 'main-sequence' },
			{ type: 'track-node/move', sequenceId: 'main-sequence', nodeId: 'voice', parentFolderId: 'stems', index: 0 },
		],
	}, { now: NOW });
}

function routeGuitarThroughStems() {
	const grouped = applySoundscaperProjectCommand(makeStemsFolder(), {
		type: 'batch', commands: [
			{ type: 'mixer/bus-add', busType: 'group', bus: { id: 'guitar-bus', name: 'Guitar bus' } },
			{ type: 'mixer/route-update', trackId: 'guitar', changes: { groupId: 'guitar-bus' } },
		],
	}, { now: NOW });
	return replaceEdges(grouped, grouped.mixer.edges.map(edge => edge.id === 'assignment:mixer-node:guitar-bus:master'
		? { ...edge, id: 'guitar-bus-to-stems', destination: { kind: 'mixer-node', id: 'stems' } }
		: edge));
}

function routeStemsToAuxiliary() {
	const foldered = makeStemsFolder();
	return applySoundscaperProjectCommand(foldered, {
		type: 'mixer-graph/set', expected: { ...foldered.mixer }, mixer: {
			...foldered.mixer,
			outputs: [...foldered.mixer.outputs, { id: 'stems-aux', name: 'Stems aux', role: 'auxiliary', channelCount: 2 }],
			edges: [...foldered.mixer.edges, { id: 'stems-to-aux', kind: 'assignment', source: { kind: 'mixer-node', id: 'stems' },
				destination: { kind: 'output', id: 'stems-aux' }, position: 'post-fader', level: 1, enabled: true, channelMap: [0, 1] }],
		},
	}, { now: NOW });
}

function replaceEdges(previous: ReturnType<typeof project>, edges: readonly MixerEdgeV21[]) {
	return applySoundscaperProjectCommand(previous, {
		type: 'mixer-graph/set', expected: { ...previous.mixer }, mixer: { ...previous.mixer, edges },
	}, { now: NOW });
}

function dissolveStems(previous: ReturnType<typeof project>) {
	return applySoundscaperProjectCommand(previous, {
		type: 'track-folder/remove', folderId: 'stems', disposition: 'promote',
	}, { now: NOW });
}

function project(peers: readonly ReturnType<typeof createAudioTrack>[] = []) {
	return createSoundscaperProject({
		id: 'folder-bus-removal', title: 'Folder bus removal', now: NOW,
		tracks: [
			createAudioTrack({ id: 'voice', name: 'Voice', clipIds: [] }),
			createAudioTrack({ id: 'guitar', name: 'Guitar', clipIds: [] }),
			...peers,
		],
		sequences: [{ id: 'main-sequence', trackIds: ['voice', 'guitar', ...peers.map(({ id }) => id)] }],
		primarySequenceId: 'main-sequence',
	});
}
