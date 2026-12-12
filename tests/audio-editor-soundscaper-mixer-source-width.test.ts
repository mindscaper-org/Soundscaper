/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { projectSoundscaperMixerChannelMaps } from '../src/soundscaper/editor-mixer-channel-maps.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';

void test('mono track routes do not scan the source inventory for playback widths', () => {
	const source = createAudioSource({ id: 'mixer-voice-source', channelCount: 1, frameCount: 160, sampleRate: 48_000 });
	const clip = createAudioClip({ id: 'mixer-voice-clip', sourceId: source.id, durationFrames: 160 });
	const track = createAudioTrack({ id: 'mixer-voice-track', clipIds: [clip.id] });
	const project = createSoundscaperProject({ id: 'mixer-mono-widths', sources: [source], clips: [clip], tracks: [track] });
	const assignment = project.mixer.edges.find(edge => edge.source.kind === 'track' && edge.source.id === track.id);
	assert.ok(assignment);
	assert.deepEqual(assignment.channelMap, [0, 0]);
	assert.ok(project.mixer.edges.some(edge => edge.source.kind === 'master' && edge.channelMap.includes(1)));

	let reads = 0;
	const observed = { ...project, sources: project.sources.map(entry => new Proxy(entry, {
		get(target, key, receiver) {
			if (key === 'channelCount') reads += 1;
			return Reflect.get(target, key, receiver);
		},
	})) };
	assert.equal(projectSoundscaperMixerChannelMaps(observed), observed);
	assert.equal(reads, 0);

	const withStereoAssignment = (enabled: boolean) => ({
		...observed,
		mixer: { ...observed.mixer, edges: observed.mixer.edges.map(edge => edge.id === assignment.id
			? { ...edge, enabled, channelMap: [0, 1] } : edge) },
	});
	const disabled = withStereoAssignment(false);
	assert.equal(projectSoundscaperMixerChannelMaps(disabled), disabled);
	assert.equal(reads, 0);

	const active = withStereoAssignment(true);
	const projected = projectSoundscaperMixerChannelMaps(active);
	assert.equal(reads, 1);
	assert.deepEqual(projected.mixer.edges.find(edge => edge.id === assignment.id)?.channelMap, [0, -1]);
	assert.deepEqual(active.mixer.edges.find(edge => edge.id === assignment.id)?.channelMap, [0, 1]);
});
