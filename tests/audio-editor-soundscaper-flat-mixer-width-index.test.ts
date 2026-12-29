/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createAudioEditorProjectV17 } from '../src/common/editor/project-v17.ts';
import { importSoundscaperAudacityProject } from '../src/soundscaper/editor-audacity-project-import.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray } from './helpers/generated-fixture-arrays.ts';

void test('flat import admits width records once while preserving their first exact match', () => {
	const groups = createFixtureArray(12, (index) => ({ id: `group-${String(index)}` }));
	const sends = createFixtureArray(12, (index) => ({ id: `send-${String(index)}` }));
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

void test('legacy flat mixer import skips normalizing default bus racks again', async context => {
	const frames = 32;
	const source = createAudioSource({ id: 'legacy-dialogue', frameCount: frames, channelCount: 2 });
	const clip = createAudioClip({ id: 'legacy-clip', sourceId: source.id, durationFrames: frames });
	const track = createAudioTrack({ id: 'voice', clipIds: [clip.id] });
	const otherTracks = createFixtureArray(64, (index) => createAudioTrack({ id: `legacy-independent-${index}` }));
	const groups = createFixtureArray(24, (index) => ({ id: `group-${String(index)}`, gain: 0.5 }));
	const sends = createFixtureArray(24, (index) => ({ id: `send-${String(index)}` }));
	const decoded = createAudioEditorProjectV17({ sources: [source], clips: [clip], tracks: [track, ...otherTracks],
		mixer: { groups, sends, routes: { [track.id]: { groupId: 'group-0', sends: {} } } } });
	const freeze = Object.freeze;
	let extraGraphAdmissions = 0;
	let unrelatedParentRecords = 0;
	const set = Map.prototype.set;
	const parentProbe = context.mock.method(Map.prototype, 'set', function (this: Map<unknown, unknown>, id: unknown, value: unknown) {
		if (typeof id === 'string' && id.startsWith('legacy-independent-') && value === null
			&& new Error().stack?.includes('at importSoundscaperAudacityMixer')) unrelatedParentRecords += 1;
		return set.call(this, id, value);
	});
	const probe = context.mock.method(Object, 'freeze', (value: unknown) => {
		if (value && typeof value === 'object' && 'groups' in value && 'edges' in value) {
			const stack = new Error().stack;
			if (stack?.includes('at normalizeMixerGraphV21') && stack.includes('at importSoundscaperAudacityMixer')
				&& !stack.includes('at applyMixerSurfaceCommandV21')) extraGraphAdmissions += 1;
		}
		return freeze(value);
	});
	let imported: ReturnType<typeof importSoundscaperAudacityProject>;
	try {
		imported = importSoundscaperAudacityProject(decoded, { stripChannelCounts: [{ id: 'send-23', channelCount: 1 }], sendTaps: [] });
	} finally { probe.mock.restore(); parentProbe.mock.restore(); }
	assert.deepEqual(imported.mixer.groups.map(({ id, gain, channelCount }) => [id, gain, channelCount]),
		groups.map(({ id, gain }) => [id, gain, 2]));
	assert.deepEqual(imported.mixer.sends.map(({ id, channelCount }) => [id, channelCount]),
		sends.map(({ id }, index) => [id, index === 23 ? 1 : 2]));
	assert.deepEqual(imported.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === track.id)?.destination,
		{ kind: 'mixer-node', id: 'group-0' });
	const fixture = await audioRenderCustody(context);
	const pcm = [new Float32Array(frames).fill(0.125), new Float32Array(frames).fill(0.375)];
	pcm[0]![0] = -0;
	await fixture.open(imported, new Map([[source.id, pcm]]));
	assert.deepEqual((await fixture.render(frames)).map(channel => channel[frames - 1]), [0.0625, 0.1875]);
	context.diagnostic(`${String(extraGraphAdmissions)} extra graph admissions across 48 imported buses`);
	assert.equal(extraGraphAdmissions, 1, 'only the explicit mono width needs a second graph admission');
	context.diagnostic(`${unrelatedParentRecords} unrelated folder parent records indexed during legacy mixer import`);
	assert.equal(unrelatedParentRecords, 0);
});

void test('legacy foldered import discovers shared mixer ancestors once', async context => {
	const frames = 64;
	const dialogue = createAudioSource({ id: 'dialogue', frameCount: frames, channelCount: 2 });
	const reference = createAudioSource({ id: 'reference', frameCount: frames, channelCount: 2 });
	const dialogueClip = createAudioClip({ id: 'voice-edit', sourceId: dialogue.id, durationFrames: frames });
	const referenceClip = createAudioClip({ id: 'guide-edit', sourceId: reference.id, durationFrames: frames, timelineStartFrame: frames });
	const voice = createAudioTrack({ id: 'voice', clipIds: [dialogueClip.id] });
	const guide = createAudioTrack({ id: 'guide', clipIds: [referenceClip.id] });
	const peers = createFixtureArray(63, (index) => createAudioTrack({ id: `nested-peer-${String(index)}` }));
	const chain = createFixtureArray(12, (index) => `mix-folder-${String(index)}`);
	const branching = 'reference-folder';
	const empty = 'empty-folder';
	const known = new Set([...chain, branching]);
	const decoded = createAudioEditorProjectV17({
		id: 'legacy-nested-mix', sources: [dialogue, reference], clips: [dialogueClip, referenceClip],
		tracks: [voice, ...peers, guide], trackFolders: [...chain, branching, empty].map(id => ({ id, name: id })),
		sequences: [{ id: 'main-sequence', trackNodes: [
			...chain.map((id, index) => ({ kind: 'folder' as const, id, parentFolderId: chain[index - 1] ?? null })),
			...[voice, ...peers].map(({ id }) => ({ kind: 'track' as const, id, parentFolderId: chain.at(-1)! })),
			{ kind: 'folder', id: branching, parentFolderId: chain[3]! },
			{ kind: 'track', id: guide.id, parentFolderId: branching },
			{ kind: 'folder', id: empty, parentFolderId: null },
		] }],
	});
	const add = Set.prototype.add;
	let ancestorVisits = 0;
	const probe = context.mock.method(Set.prototype, 'add', function (this: Set<unknown>, value: unknown) {
		if (typeof value === 'string' && known.has(value)
			&& new Error().stack?.includes('createFolderAwareDefaultMixerGraph')) ancestorVisits++;
		return add.call(this, value);
	});
	let imported: ReturnType<typeof importSoundscaperAudacityProject>;
	try { imported = importSoundscaperAudacityProject(decoded); }
	finally { probe.mock.restore(); }
	assert.deepEqual(imported.mixer.groups.map(({ id }) => id), [...[...chain].reverse(), branching]);
	const bySource = new Map(imported.mixer.edges.filter(edge => edge.source.kind !== 'master')
		.map(edge => ['id' in edge.source ? edge.source.id : '', edge.destination]));
	for (const [index, id] of chain.entries()) assert.deepEqual(bySource.get(id), index === 0
		? { kind: 'master' } : { kind: 'mixer-node', id: chain[index - 1] });
	for (const { id } of [voice, ...peers]) assert.deepEqual(bySource.get(id), { kind: 'mixer-node', id: chain.at(-1) });
	assert.deepEqual(bySource.get(guide.id), { kind: 'mixer-node', id: branching });
	assert.deepEqual(bySource.get(branching), { kind: 'mixer-node', id: chain[3] });
	const samples = [new Float32Array(frames).fill(0.125), new Float32Array(frames).fill(-0.25)];
	const guidePcm = [new Float32Array(frames).fill(0.375), new Float32Array(frames).fill(-0.5)];
	samples[0]![0] = -0;
	guidePcm[1]![0] = -0;
	const fixture = await audioRenderCustody(context);
	await fixture.open(imported, new Map([[dialogue.id, samples], [reference.id, guidePcm]]));
	assert.deepEqual(clipboardProject(fixture.controller.project).mixer, imported.mixer);
	const mix = await fixture.render(2 * frames);
	assert.deepEqual(mix.map(channel => [channel[frames - 1], channel[2 * frames - 1]]), [[0.125, 0.375], [-0.25, -0.5]]);
	assertPcmChannelsEqual(await readCustodyPcm(fixture.store, dialogue), samples, 'original signed-zero dialogue PCM');
	assertPcmChannelsEqual(await readCustodyPcm(fixture.store, reference), guidePcm, 'original signed-zero guide PCM');
	assert.equal(ancestorVisits, known.size);
});
