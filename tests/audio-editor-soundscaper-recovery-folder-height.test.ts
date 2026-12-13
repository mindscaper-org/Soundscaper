/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAutomationLaneV21 } from '../src/common/editor/automation-lane-v21.ts';
import { projectForRuntimeConsumers } from '../src/common/editor/project-current-runtime.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { audioBufferChannels } from '../src/common/editor/rendered-audio-channels.ts';
import { TRACK_FOLDER_V12_DEFAULTS } from '../src/common/editor/track-folder-v12.ts';
import { createSoundscaperProjectRecoveryActions } from '../src/soundscaper/editor-project-recovery-service.ts';
import { createSoundscaperEphemeralProjectStore } from '../src/soundscaper/editor-project-store.ts';
import { createSoundscaperProject, validateSoundscaperProject, type SoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createNodeWebAudioEngineFactory } from './helpers/node-web-audio-engine.ts';

for (const damage of ['unrelated-metadata', 'folder-height', 'missing-collapse', 'invalid-collapse', 'invalid-collapse-and-mute',
	'duplicate-folder-id', 'missing-parent', 'mixer-owner'] as const) {
	void test(`A reopened Recover Copy respects a muted folder after ${damage}`, async context => {
		const store = createSoundscaperEphemeralProjectStore();
		context.after(async () => { await store.close(); });
		const engine = createNodeWebAudioEngineFactory(context).createEngine();
		const entries = await Promise.all(['voice', 'music'].map(async (name, index) => {
			const pcm = new Float32Array(64).fill(index === 0 ? 0.5 : -0.25);
			const source = createAudioSource({ id: `${name}-source`, frameCount: pcm.length, sampleRate: 48_000, channelCount: 1 });
			const clip = createAudioClip({ id: `${name}-clip`, sourceId: source.id, durationFrames: pcm.length, timelineStartFrame: index * 128 });
			const track = createAudioTrack({ id: name, clipIds: [clip.id] });
			const writer = await store.beginSourceWrite(source.storageKey, source);
			await writer.write([pcm]);
			await writer.commit();
			return { pcm, source, clip, track };
		}));
		const base = createSoundscaperProject({ id: 'recover-folder-height', primarySequenceId: 'programme', masterChannels: 1,
			sources: entries.map(({ source }) => source), clips: entries.map(({ clip }) => clip), tracks: entries.map(({ track }) => track),
			trackFolders: [{ id: 'scratch-voice', name: 'Scratch voice', mute: true, height: 165, collapsed: true }],
			sequences: [{ id: 'programme', trackNodes: [{ kind: 'folder', id: 'scratch-voice', parentFolderId: null },
				{ kind: 'track', id: 'voice', parentFolderId: 'scratch-voice' }, { kind: 'track', id: 'music', parentFolderId: null }] }],
		});
		const gainLane = normalizeAutomationLaneV21({ id: 'scratch-gain', address: { kind: 'strip', strip: { kind: 'mixer-node', id: 'scratch-voice' }, parameterId: 'gain' },
			timebase: 'absolute-samples', points: [{ id: 'gain-entry', position: 0, value: 0.375 }], segments: [] });
		const project = createSoundscaperProject({ ...base,
			mixer: { ...base.mixer, groups: base.mixer.groups.map(group => ({ ...group, gain: 0.625 })) }, automationLanes: [gainLane] });
		const render = async (value: SoundscaperProject) => {
			const buffers = new Map<string, AudioBuffer>();
			for (const source of value.sources) {
				assert.equal(source.kind, 'audio');
				const pcm: number[] = [];
				for await (const chunk of store.readSourceChunks(source.storageKey)) pcm.push(...chunk.channels[0]!);
				assert.deepEqual(pcm, [...entries.find(entry => entry.source.id === source.id)!.pcm]);
				const buffer = new AudioBuffer({ numberOfChannels: 1, length: pcm.length, sampleRate: source.sampleRate });
				buffer.copyToChannel(Float32Array.from(pcm), 0);
				buffers.set(source.id, buffer);
			}
			engine.loadProject(projectForRuntimeConsumers(value), buffers);
			return audioBufferChannels(await engine.renderMix({ startFrame: 0, endFrame: 192, includeTail: false }))[0]!.slice();
		};
		const expected = await render(project);
		assert.ok(expected.slice(0, 64).every(sample => sample === 0));
		assert.ok(expected[140]! < -0.1);
		const folder = project.trackFolders[0]!;
		const invalidCollapse = damage === 'invalid-collapse' || damage === 'invalid-collapse-and-mute';
		const corruptedFolder: Record<string, unknown> = invalidCollapse ? { ...folder, collapsed: 'expanded' }
			: damage === 'missing-collapse' ? { ...folder } : { ...folder, height: 1 };
		if (damage === 'missing-collapse') delete corruptedFolder.collapsed;
		if (damage === 'invalid-collapse-and-mute') corruptedFolder.mute = 'mute unknown';
		const broken = { ...project, trackFolders: [corruptedFolder,
			...(damage === 'duplicate-folder-id' ? [{ ...folder, name: 'Another voice folder', mute: false }] : [])] };
		const damaged = damage === 'unrelated-metadata' ? { ...project, metadata: { damaged: true } } : {
			...broken,
			...(damage === 'missing-parent' ? { sequences: project.sequences.map(sequence => ({ ...sequence,
				trackNodes: sequence.trackNodes.map(node => node.id === 'voice' ? { ...node, parentFolderId: 'missing-folder' } : node),
			})) } : {}),
			...(damage === 'mixer-owner' ? { mixer: { ...project.mixer,
				groups: project.mixer.groups.map(group => ({ ...group, name: 'Conflicting group name' })),
			} } : {}),
		};
		await store.saveProject(project);
		assert.throws(() => validateSoundscaperProject(damaged));
		store.memory.projects.set(project.id, damaged);
		const recovery = createSoundscaperProjectRecoveryActions(store);
		const review = await recovery.inspect(project.id);
		assert.equal(review.candidates[0]?.status, 'repairable');
		const copy = await recovery.recover(review, 0);
		const reopened: unknown = await store.loadProject(copy.project.id);
		assert.ok(validateSoundscaperProject(reopened));
		assert.notEqual(reopened.id, project.id);
		assert.deepEqual(store.memory.projects.get(project.id), damaged);
		assert.deepEqual(reopened.sources, project.sources);
		assert.deepEqual(reopened.clips, project.clips);
		const rendered = await render(reopened);
		assert.deepEqual(rendered.slice(128, 192), expected.slice(128, 192));
		const presentationReports = copy.changes.filter(({ path }) => path.endsWith('.height') || path.endsWith('.collapsed'));
		if (damage === 'duplicate-folder-id' || damage === 'missing-parent' || damage === 'mixer-owner' || damage === 'invalid-collapse-and-mute') {
			assert.deepEqual(reopened.trackFolders, []);
			assert.deepEqual(presentationReports, []);
			return;
		}
		assert.equal(rendered[30], expected[30], `Scratch voice frame 30 after recovery was ${String(rendered[30])}, expected ${String(expected[30])}`);
		assert.deepEqual(rendered, expected);
		const repairs = damage === 'folder-height' ? { height: TRACK_FOLDER_V12_DEFAULTS.height }
			: damage === 'missing-collapse' || damage === 'invalid-collapse' ? { collapsed: TRACK_FOLDER_V12_DEFAULTS.collapsed } : {};
		assert.deepEqual(reopened.trackFolders, [{ ...folder, ...repairs }]);
		assert.deepEqual(reopened.mixer, project.mixer);
		assert.deepEqual(reopened.automationLanes, project.automationLanes);
		assert.deepEqual(reopened.sequences, project.sequences);
		assert.deepEqual(presentationReports.map(({ path, reasonCode }) => [path, reasonCode]),
			Object.keys(repairs).map(field => [`trackFolders[0].${field}`, 'data-reset']));
	});
}
