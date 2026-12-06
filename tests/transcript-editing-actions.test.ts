/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranscriptEditingActions } from '../src/common/editor/controller/composition/internal/transcript-editing-actions.ts';
import { createAssistanceTranscriptBodyPublicationV1 } from '../src/common/editor/assistance/transcript-body-publication-v1.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectHistory as createEditorHistory, executeSoundscaperProjectCommand as executeEditorCommand, undoSoundscaperProjectCommand as undoEditorCommand, redoSoundscaperProjectCommand as redoEditorCommand } from '../src/soundscaper/editor-project-history.ts';
import { resolveRuntimeProjectProjection } from '../src/common/editor/runtime-clip-projection.ts';
import { createEffect } from '../src/common/editor/effects.js';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';

function fixture(twoTracks = false, speakers = false) {
	const publication = createAssistanceTranscriptBodyPublicationV1({ assetId: 'transcript-a',
		review: { kind: 'transcript', language: 'en', segments: speakers ? [
			{ startSeconds: 0.25, endSeconds: 0.75, text: 'One.', speaker: 'Speaker 1', words: [
				{ text: 'One.', startSeconds: 0.35, endSeconds: 0.65, confidence: null },
			] },
			{ startSeconds: 1, endSeconds: 1.5, text: 'Two.', speaker: 'Speaker 2', words: [] },
			{ startSeconds: 1.5, endSeconds: 2, text: 'Unknown.', speaker: null, words: [] },
			{ startSeconds: 2.25, endSeconds: 3, text: 'Three.', speaker: 'Speaker 1', words: [] },
		] : [{ startSeconds: 0, endSeconds: 3,
			text: 'One two three.', speaker: null, words: [
				{ text: 'One', startSeconds: 0, endSeconds: 1, confidence: null },
				{ text: 'two', startSeconds: 1, endSeconds: 2, confidence: null },
				{ text: 'three.', startSeconds: 2, endSeconds: 3, confidence: null },
			] }] },
		selectedMedia: { sampleRate: 48_000, sourceVideoTimingSha256: null, selectionFence: {
			schemaFamily: 'soundscaper', schemaVersion: 1, projectId: 'project', revision: 0,
			sequenceId: 'main', occurrenceIds: ['clip'], sourceId: 'source', sourceSha256: 'ab'.repeat(32),
			sourceStartFrame: 0, sourceEndFrame: 144_000,
			linkMembershipSha256: 'cd'.repeat(32), timingAuthoritySha256: 'ef'.repeat(32),
		} }, model: { modelId: 'parakeet', artifactSha256s: ['12'.repeat(32)] }, recipe: { id: 'speech-transcript', version: 1 } });
	const source = createAudioSource({ id: 'source', name: 'Speech', storageKey: 'source',
		contentSha256: 'ab'.repeat(32), sampleRate: 48_000, frameCount: 144_000, channelCount: 1 });
	const clip = createAudioClip({ id: 'clip', sourceId: source.id, timelineStartFrame: 0,
		durationFrames: 144_000, sourceStartFrame: 0, sourceDurationFrames: 144_000 });
	const project = createSoundscaperProject({ id: 'project', sampleRate: 48_000,
		sources: [source], clips: [clip, ...(twoTracks ? [{ ...clip, id: 'copy' }] : [])],
		tracks: [createAudioTrack({ id: 'track', clipIds: ['clip'] }),
			...(twoTracks ? [createAudioTrack({ id: 'track-b', clipIds: ['copy'] })] : []),
			{ id: 'transcript-track', type: 'label', name: 'Transcript', labels: [], opaqueExtensions: {
				'org.soundscaper.assistance-transcript-v1': { schemaVersion: 1, assetId: publication.reference.id },
			} }], assistanceAssets: [publication.reference],
		sequences: [{ id: 'main', rate: { num: 30, den: 1 }, trackIds: ['track', ...(twoTracks ? ['track-b'] : []), 'transcript-track'] }], primarySequenceId: 'main' });
	let history = createEditorHistory(project);
	const state = { readOnly: false };
	let body: unknown = new Blob([Uint8Array.from(publication.bytes)]);
	let loadBody = () => body;
	const commands: AudioEditorCommand[] = [];
	const actions = createTranscriptEditingActions({ state, getProject: () => history.present,
		store: { loadMediaAsset: () => loadBody() }, commit: command => {
			commands.push(command); history = executeEditorCommand(history, command);
		} });
	return { actions, state, commands, get history() { return history; }, set history(value) { history = value; },
		corrupt: () => { body = new Blob(['{}']); }, deferBody: () => {
			let release!: () => void;
			const pending = new Promise<unknown>(resolve => { release = () => resolve(body); });
			loadBody = () => pending;
			return release;
		} };
}

test('splits a trimmed, moved recording into aligned speaker clips in one undoable edit', async () => {
	const f = fixture(true, true);
	const original = f.history.present;
	f.history = createEditorHistory(createSoundscaperProject({ ...original, clips: original.clips.map(clip =>
		clip.id === 'clip' ? { ...clip, timelineStartFrame: 96_000, sourceStartFrame: 24_000,
			durationFrames: 108_000, sourceDurationFrames: 108_000 } : clip) }));
	const before = f.history.present;
	const count = await f.actions.splitBySpeaker('project', before.revision, 'track', 'clip');
	assert.equal(count, 2);
	assert.equal(f.commands.length, 1);
	assert.deepEqual(f.history.present.sources, before.sources);
	assert.deepEqual(f.history.present.tracks.slice(0, 3), before.tracks);
	assert.deepEqual(f.history.present.clips.slice(0, 2), before.clips);
	const runtime = resolveRuntimeProjectProjection(f.history.present);
	const tracks = f.history.present.tracks.slice(3);
	assert.deepEqual(tracks.map(track => [track.name, track.type === 'audio' && track.mute,
		track.type === 'audio' && track.clipIds.map(id => {
			const clip = runtime.clips.find(candidate => candidate.id === id)!;
			return [clip.sourceId, clip.timelineStartFrame, clip.sourceStartFrame, clip.durationFrames];
		})]), [
		['Speaker 1', true, [['source', 96_000, 24_000, 12_000], ['source', 180_000, 108_000, 24_000]]],
		['Speaker 2', true, [['source', 120_000, 48_000, 24_000]]],
	]);
	f.history = undoEditorCommand(f.history);
	assert.deepEqual(f.history.present.tracks, before.tracks);
	assert.deepEqual(f.history.present.clips, before.clips);
	f.history = redoEditorCommand(f.history);
	assert.deepEqual(f.history.present.tracks.slice(3), tracks);
});

test('speaker splitting requires attributed audio and rejects stale or locked edits atomically', async () => {
	const plain = fixture();
	assert.equal(await plain.actions.splitBySpeaker('project', plain.history.present.revision, 'track'), 0);
	assert.equal(plain.commands.length, 0);
	const f = fixture(false, true);
	const revision = f.history.present.revision;
	f.state.readOnly = true;
	await assert.rejects(f.actions.splitBySpeaker('project', revision, 'track'), /read-only/iu);
	f.state.readOnly = false;
	const release = f.deferBody();
	const splitting = f.actions.splitBySpeaker('project', revision, 'track');
	f.history = executeEditorCommand(f.history, { type: 'track/update', trackId: 'track', changes: { locked: true } });
	release();
	await assert.rejects(splitting, /audio changed/iu);
	await assert.rejects(f.actions.splitBySpeaker('project', f.history.present.revision, 'track'), /locked/iu);
	assert.equal(f.commands.length, 0);
});

test('a track-wide speaker split follows reversed audio across source and project rates', async () => {
	const f = fixture(false, true);
	const original = f.history.present, clip = original.clips[0]!;
	f.history = createEditorHistory(createSoundscaperProject({ ...original, sampleRate: 96_000,
		clips: [{ ...clip, durationFrames: 288_000, reversed: true },
			{ ...clip, id: 'later', timelineStartFrame: 300_000, durationFrames: 288_000 }],
		tracks: original.tracks.map(track => track.id === 'track' ? { ...track, clipIds: ['clip', 'later'] } : track),
	}));
	assert.equal(await f.actions.splitBySpeaker('project', f.history.present.revision, 'track'), 2);
	const runtime = resolveRuntimeProjectProjection(f.history.present);
	const speaker = f.history.present.tracks.find(track => track.name === 'Speaker 1');
	assert.equal(speaker?.type, 'audio');
	assert.deepEqual(speaker.clipIds.map(id => {
		const clip = runtime.clips.find(clip => clip.id === id)!;
		return [clip.timelineStartFrame, clip.durationFrames, clip.sourceStartFrame, clip.reversed];
	}), [[0, 72_000, 108_000, true], [216_000, 48_000, 12_000, true],
		[324_000, 48_000, 12_000, false], [516_000, 72_000, 108_000, false]]);
});

test('deleting a transcript word ripples audio once and undo/redo restores both projections', async () => {
	const f = fixture();
	const before = await f.actions.read('project');
	assert.deepEqual(before.words.map(word => word.text), ['One', 'two', 'three.']);
	await f.actions.remove('project', before.revision, [before.words[1]!.id]);
	assert.equal(f.commands.length, 1);
	const after = await f.actions.read('project');
	assert.deepEqual(after.words.map(word => [word.text, word.startFrame]), [['One', 0], ['three.', 48_000]]);
	assert.equal(Math.max(...resolveRuntimeProjectProjection(f.history.present).clips.map(clip => clip.timelineEndFrame)), 96_000);
	f.history = undoEditorCommand(f.history);
	assert.deepEqual((await f.actions.read('project')).words.map(word => word.text), ['One', 'two', 'three.']);
	f.history = redoEditorCommand(f.history);
	assert.deepEqual((await f.actions.read('project')).words.map(word => word.text), ['One', 'three.']);
});

test('corrupt bodies, stale selections, unknown words and read-only documents cannot delete audio', async () => {
	const f = fixture(), document = await f.actions.read('project');
	await assert.rejects(f.actions.remove('project', document.revision, ['forged-word']), /unavailable/iu);
	f.state.readOnly = true;
	await assert.rejects(f.actions.remove('project', document.revision, [document.words[0]!.id]), /read-only/iu);
	f.state.readOnly = false;
	await assert.rejects(f.actions.remove('project', document.revision + 1, [document.words[0]!.id]), /no longer matches/iu);
	f.corrupt();
	await assert.rejects(f.actions.read('project'), /integrity/iu);
	assert.equal(f.commands.length, 0);
});

test('a text selection across overlapping tracks deletes only the selected passage on each track', async () => {
	const f = fixture(true), document = await f.actions.read('project');
	const selected = document.words.filter(word => word.trackId === 'track' ? word.text === 'three.' : word.text === 'One');
	await f.actions.remove('project', document.revision, selected.map(word => word.id));
	const after = await f.actions.read('project');
	assert.deepEqual(after.words.filter(word => word.trackId === 'track').map(word => word.text), ['One', 'two']);
	assert.deepEqual(after.words.filter(word => word.trackId === 'track-b').map(word => word.text), ['two', 'three.']);
	assert.equal(f.commands.length, 1);
});

test('deleting displayed passages preserves untranscribed audio between them on the same track', async () => {
	const f = fixture();
	const original = f.history.present, source = original.sources[0]!;
	const updated = createSoundscaperProject({ ...original,
		sources: [...original.sources, { ...source, id: 'music', storageKey: 'music' }],
		clips: [original.clips[0]!, createAudioClip({ id: 'bed', sourceId: 'music', timelineStartFrame: 144_000,
			durationFrames: 144_000 }), { ...original.clips[0]!, id: 'second-passage', timelineStartFrame: 288_000 }],
		tracks: original.tracks.map(track => track.id === 'track' ? { ...track, clipIds: ['clip', 'bed', 'second-passage'] } : track),
	});
	f.history = createEditorHistory(updated);
	const before = await f.actions.read('project');
	assert.equal(before.words.length, 6);
	await f.actions.remove('project', before.revision, before.words.map(word => word.id));
	assert.deepEqual(resolveRuntimeProjectProjection(f.history.present).clips.map(clip =>
		[clip.id, clip.timelineStartFrame, clip.durationFrames]), [['bed', 0, 144_000]]);
	assert.equal((await f.actions.read('project')).words.length, 0);
	f.history = undoEditorCommand(f.history);
	assert.equal((await f.actions.read('project')).words.length, 6);
});

test('an asynchronous read tolerates selection changes and refuses changed transcript geometry', async () => {
	const f = fixture(), release = f.deferBody();
	const reading = f.actions.read('project');
	f.history = executeEditorCommand(f.history, { type: 'selection/set', startFrame: 48_000, endFrame: 96_000,
		trackIds: ['track'], clipIds: ['clip'], frequencyRange: null });
	release();
	assert.equal((await reading).words.length, 3);
	const changed = fixture(), releaseChanged = changed.deferBody();
	const stale = changed.actions.read('project');
	changed.history = executeEditorCommand(changed.history, { type: 'track/update', trackId: 'track', changes: { locked: true } });
	releaseChanged();
	await assert.rejects(stale, /audio changed/iu);
});

test('deleting the final transcript passage retires an empty track freeze and remains undoable', async () => {
	const f = fixture();
	const original = f.history.present;
	const source = original.sources[0]!;
	const frozen = createSoundscaperProject({ ...original,
		sources: [...original.sources, { ...source, id: 'frozen-source', storageKey: 'frozen-source' }],
		tracks: original.tracks.map(track => track.id !== 'track' ? track : { ...track,
			effects: [createEffect('delay', { params: { time: .05, feedback: 0, mix: .5 } })], audioFreeze: {
			schemaVersion: 1, derivedSourceId: 'frozen-source', renderStartFrame: 0, renderFrameCount: 144_000,
			capturePosition: 'post-insert-pre-strip', inputDigestSha256: '12'.repeat(32),
			rackDigestSha256: '34'.repeat(32), automationDigestSha256: '56'.repeat(32), freshnessDigestSha256: '78'.repeat(32),
		} }),
	});
	f.history = createEditorHistory(frozen);
	const document = await f.actions.read('project');
	await f.actions.remove('project', document.revision, document.words.map(word => word.id));
	assert.deepEqual(f.history.present.tracks.find(track => track.id === 'track')?.clipIds, []);
	assert.equal(f.history.present.tracks.find(track => track.id === 'track')?.audioFreeze, undefined);
	assert.equal((await f.actions.read('project')).words.length, 0);
	f.history = undoEditorCommand(f.history);
	assert.deepEqual(f.history.present.tracks.find(track => track.id === 'track')?.audioFreeze,
		frozen.tracks.find(track => track.id === 'track')?.audioFreeze);
	assert.equal((await f.actions.read('project')).words.length, 3);
});
