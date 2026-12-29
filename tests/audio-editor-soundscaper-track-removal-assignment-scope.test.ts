/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { readCustodyPcm } from './helpers/audio-project-archive-pcm-custody.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';
import { createFixtureArray, createFixtureSamples } from './helpers/generated-fixture-arrays.ts';

void test('removing the last Auxiliary feeder does not allocate per-route assignment arrays', async context => {
	const fixture = await audioRenderCustody(context);
	const { controller, store } = fixture;
	const frames = 128;
	const voice = createAudioSource({ id: 'voice-pcm', frameCount: frames, channelCount: 2, sampleRate: 48_000 });
	const auxPcm = createAudioSource({ id: 'aux-pcm', frameCount: frames, channelCount: 2, sampleRate: 48_000 });
	const voiceClip = createAudioClip({ id: 'voice-clip', sourceId: voice.id, durationFrames: frames });
	const auxClip = createAudioClip({ id: 'aux-clip', sourceId: auxPcm.id, durationFrames: frames });
	const voiceTrack = createAudioTrack({ id: 'voice', clipIds: [voiceClip.id] });
	const auxTrack = createAudioTrack({ id: 'aux-voice', clipIds: [auxClip.id] });
	const guides = createFixtureArray(64, (index) => createAudioTrack({ id: `guide-${String(index)}` }));
	const base = createSoundscaperProject({ id: 'track-removal-assignment-scope', sampleRate: 48_000,
		sources: [voice, auxPcm], clips: [voiceClip, auxClip], tracks: [voiceTrack, auxTrack, ...guides] });
	const output = { id: 'aux-stems', name: 'Stems', role: 'auxiliary', channelCount: 2 } as const;
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer,
		outputs: [...base.mixer.outputs, output],
		edges: base.mixer.edges.map(edge => edge.source.kind === 'track' && edge.source.id === auxTrack.id
			? { ...edge, id: 'stems-source', destination: { kind: 'output', id: output.id } } : edge),
	} });
	const programme = [0.125, -0.375].map(level => createFixtureSamples(frames, (frame) => frame === 0 ? -0 : level));
	const stem = [new Float32Array(frames).fill(0.75), new Float32Array(frames).fill(0.25)];
	await fixture.open(project, new Map([[voice.id, programme], [auxPcm.id, stem]]));
	const opening = clipboardProject(controller.project);
	const before = await fixture.render(frames);
	assert.deepEqual(before.map(channel => channel[frames - 1]), [0.125, -0.375]);
	let temporaryRouteRows = 0;
	const flatMap = Array.prototype.flatMap;
	Array.prototype.flatMap = new Proxy(flatMap, {
		apply(target, receiver: unknown, args) {
			if (Array.isArray(receiver) && new Error().stack?.includes('restoreMissingTrackAssignments')) {
				temporaryRouteRows += receiver.length;
			}
			return Reflect.apply(target, receiver, args) as unknown;
		},
	});
	try { await controller.actions.track.remove(auxTrack.id); }
	finally { Array.prototype.flatMap = flatMap; }
	const removed = clipboardProject(controller.project);
	assert.deepEqual(removed.mixer.outputs, opening.mixer.outputs);
	assert.deepEqual(removed.mixer.edges.filter(edge => edge.destination.kind === 'output' && edge.destination.id === output.id),
		[{ id: 'assignment:master:output:aux-stems:silent', kind: 'assignment', source: { kind: 'master' },
			destination: { kind: 'output', id: output.id }, position: 'post-fader', enabled: true, level: 1, channelMap: [-1, -1] }]);
	assert.deepEqual(removed.mixer.edges.filter(edge => edge.destination.kind !== 'output' || edge.destination.id !== output.id),
		opening.mixer.edges.filter(edge => edge.id !== 'stems-source'));
	assertPcmChannelsEqual(await fixture.render(frames), before, 'exact Main output after removing its independent Auxiliary track');
	assertPcmChannelsEqual(await readCustodyPcm(store, voice), programme, 'original signed-zero programme');
	await controller.actions.edit.undo();
	assert.deepEqual(clipboardProject(controller.project).mixer, opening.mixer);
	assertPcmChannelsEqual(await readCustodyPcm(store, auxPcm), stem, 'original Auxiliary source after Undo');
	assert.equal(temporaryRouteRows, 0, 'assignment discovery uses one inventory instead of one array per route');
});
