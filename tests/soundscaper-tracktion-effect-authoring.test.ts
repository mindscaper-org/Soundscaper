/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperProjectFeatureCompatibilityService } from '../src/soundscaper/editor-project-feature-compatibility.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createTracktionEffectAuthoring, type TracktionEffectAuthoringController } from '../src/soundscaper/tracktion-effect-authoring.ts';
import { readTracktionEditorEdit } from '../src/soundscaper/tracktion-editor-edit.ts';
import { createTracktionSavedEffectAdmission } from '../src/soundscaper/tracktion-saved-effect-admission.ts';

const installationId = 'i' + 'a'.repeat(15);
const identity = { format: 'clap', stableId: 'test.gain', sha256: 'b'.repeat(64) };
const bytes = Uint8Array.of(14, 51);
const changedBytes = Uint8Array.of(14, 99);
const gain = { index: 0, id: 'gain', name: 'Gain', label: '', defaultValue: 0.5, minimumValue: 0, maximumValue: 1, flags: 0, value: 0.5 };

test('authoring persists the default state and commits an immediately admitted Tracktion rack slot', async () => {
	const fixture = authoringFixture();
	const insert = fixture.authoring.target();
	assert.ok(insert);
	assert.ok(await insert.add(installationId));
	assert.equal(fixture.project.revision, 1);
	assert.equal(fixture.project.nativePluginStates.length, 1);
	const [state] = fixture.project.nativePluginStates;
	assert.equal(state?.stablePluginId, identity.stableId);
	assert.equal(state?.binarySha256, identity.sha256);
	assert.equal(state?.latencySamples, 37);
	assert.deepEqual(fixture.events, ['open', 'persist', 'commit']);
	const compatibility = createSoundscaperProjectFeatureCompatibilityService(fixture.admission.available);
	const playback = createSoundscaperPlaybackProjectService({ compatibility });
	const playable = playback.projectForPlayback(fixture.project).project;
	assert.equal(playable.nativePluginStates[0]?.continuity, 'live');
	assert.ok(readTracktionEditorEdit(playable, { renderNativePlugins: true })?.edit.includes(identity.stableId));
});

test('a native clip insert keeps its state on the clip through editing, splitting and bypass', async () => {
	const fixture = authoringFixture();
	const target = fixture.authoring.target('clip');
	assert.ok(target);
	const effectId = await target.add(installationId);
	assert.ok(effectId);
	const [audioTrack] = fixture.project.tracks;
	assert.ok(audioTrack?.type === 'audio');
	assert.equal(audioTrack.effects.length, 0);
	const [authoredClip] = fixture.project.clips;
	assert.ok(authoredClip?.kind === 'audio');
	assert.equal(authoredClip.effects?.[0]?.id, effectId);
	const editor = await target.openParameters(effectId);
	await editor.apply([{ index: 0, value: 0.75 }]);
	const original = fixture.project.nativePluginStates[0];
	assert.ok(original);
	const snapshot = readTracktionEditorEdit(fixture.project, { renderNativePlugins: true });
	assert.ok(snapshot);
	assert.ok(snapshot.effectInstances.has(original.instanceId));
	assert.match(snapshot.edit, /<AUDIOCLIP[^>]*>[\s\S]*<PLUGIN type="soundscaperOfflineEffect"/u);
	const unavailable = createSoundscaperPlaybackProjectService().projectForPlayback(fixture.project).project;
	const [dryClip] = unavailable.clips;
	assert.ok(dryClip?.kind === 'audio');
	assert.equal(dryClip.effects?.[0]?.bypassed, true);
	assert.equal(authoredClip.effects?.[0]?.bypassed, false);

	fixture.commit({ type: 'clip/split', clipId: 'clip', atFrame: 256, rightClipId: 'right' });
	const [left, right] = fixture.project.nativePluginStates;
	assert.equal(left?.instanceId, original.instanceId);
	assert.notEqual(right?.instanceId, original.instanceId);
	assert.deepEqual(right?.stateBody, original.stateBody);
	const compatibility = createSoundscaperProjectFeatureCompatibilityService(fixture.admission.available);
	const playback = createSoundscaperPlaybackProjectService({ compatibility });
	assert.equal(readTracktionEditorEdit(playback.projectForPlayback(fixture.project).project, { renderNativePlugins: true })?.effectInstances.size, 2);
	fixture.commit({ type: 'effect/update', scope: 'clip', trackId: 'clip', effectId, changes: { bypassed: true } });
	assert.equal(fixture.project.nativePluginStates[0]?.continuity, 'bypass');
	assert.equal(fixture.project.nativePluginStates[1]?.continuity, 'live');
	fixture.commit({ type: 'effect/remove', scope: 'clip', trackId: 'clip', effectId });
	assert.deepEqual(fixture.project.nativePluginStates, [right]);
});

test('track playlists keep independent native clip states and restore their saved placements', async () => {
	const fixture = authoringFixture();
	const target = fixture.authoring.target('clip');
	assert.ok(target);
	const effectId = await target.add(installationId);
	assert.ok(effectId);
	const [original] = fixture.project.nativePluginStates;
	assert.ok(original);
	fixture.commit({ type: 'track/playlist-create', trackId: 'track', id: 'copy', name: 'Copy',
		originalId: 'original', originalName: 'Original', mode: 'duplicate' });
	assert.equal(fixture.project.nativePluginStates.length, 2);
	const [independent] = target.effects();
	assert.notEqual(independent?.params.instanceId, original.instanceId);
	fixture.commit({ type: 'effect/remove', scope: 'clip', trackId: 'clip', effectId });
	assert.deepEqual(fixture.project.nativePluginStates, [original]);
	fixture.commit({ type: 'track/playlist-create', trackId: 'track', id: 'empty', name: 'Empty',
		originalId: 'ignored', originalName: 'Original', mode: 'empty' });
	fixture.commit({ type: 'track/playlist-activate', trackId: 'track', id: 'original' });
	assert.equal(target.effects()[0]?.params.instanceId, original.instanceId);
	fixture.commit({ type: 'track/playlist-activate', trackId: 'track', id: 'empty' });
	fixture.commit({ type: 'track/playlist-remove', trackId: 'track', id: 'original' });
	assert.deepEqual(fixture.project.nativePluginStates, []);
});

test('authoring neither publishes a cancelled grant nor commits into a newer project activation', async () => {
	const fixture = authoringFixture();
	const target = fixture.authoring.target();
	assert.ok(target);
	fixture.allow(false);
	assert.equal(await target.add(installationId), null);
	assert.deepEqual(fixture.events, ['open']);
	fixture.allow(true);
	fixture.onPersist(() => fixture.reopen());
	await assert.rejects(target.add(installationId), /project changed/iu);
	assert.equal(fixture.project.revision, 0);
	assert.deepEqual(fixture.events, ['open', 'open', 'persist']);
});

test('applying existing stereo effect parameters replaces the saved state and latency in one Tracktion revision', async () => {
	const fixture = authoringFixture();
	const target = fixture.authoring.target();
	assert.ok(target);
	await target.add(installationId);
	const [effect] = target.effects();
	assert.ok(effect);
	const editor = await target.openParameters(effect.id);
	assert.deepEqual(editor.parameters, [gain]);
	await editor.apply([{ index: 0, value: 0.75 }]);
	const [state] = fixture.project.nativePluginStates;
	assert.equal(fixture.project.revision, 2);
	assert.equal(state?.stateBody.sha256, createHash('sha256').update(changedBytes).digest('hex'));
	assert.equal(state?.latencySamples, 64);
	assert.deepEqual(fixture.events, ['open', 'persist', 'commit', 'parameters', 'update', 'persist', 'commit']);
	assert.ok(readTracktionEditorEdit(fixture.project, { renderNativePlugins: true })?.edit.includes(state!.stateBody.sha256));
	const reopened = await target.openParameters(effect.id);
	assert.equal(reopened.parameters[0]?.value, 0.75);
	await assert.rejects(editor.apply([{ index: 0, value: 0.1 }]), /changed/iu);
	assert.equal(fixture.project.revision, 2);
});

test('a parameter response that finishes after project activation cannot persist or commit its state', async () => {
	const fixture = authoringFixture();
	const target = fixture.authoring.target();
	assert.ok(target);
	await target.add(installationId);
	const editor = await target.openParameters(target.effects()[0]!.id);
	fixture.onUpdate(() => fixture.reopen());
	await assert.rejects(editor.apply([{ index: 0, value: 0.75 }]), /project changed/iu);
	assert.equal(fixture.project.revision, 1);
	assert.deepEqual(fixture.events, ['open', 'persist', 'commit', 'parameters', 'update']);
});

test('a vendor window publishes captured changes only when closed with save in its original project', async () => {
	const fixture = authoringFixture();
	const target = fixture.authoring.target();
	assert.ok(target);
	const effectId = await target.add(installationId);
	assert.ok(effectId);
	const discarded = await target.openVendorWindow(effectId);
	await discarded.close(false);
	assert.equal(fixture.project.revision, 1);
	const saved = await target.openVendorWindow(effectId);
	await saved.close(true);
	assert.equal(fixture.project.revision, 2);
	assert.equal(fixture.project.nativePluginStates[0]?.stateBody.sha256, createHash('sha256').update(changedBytes).digest('hex'));
	const stale = await target.openVendorWindow(effectId);
	fixture.reopen();
	await assert.rejects(stale.close(true), /project changed/iu);
	await stale.close(false);
	assert.equal(fixture.project.revision, 2);
	assert.deepEqual(fixture.events, ['open', 'persist', 'commit', 'vendor-open', 'vendor-discard', 'vendor-open',
		'vendor-save', 'persist', 'commit', 'vendor-open', 'vendor-discard']);
});

function authoringFixture() {
	let project = createSoundscaperProject({ id: 'song', sampleRate: 48_000,
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		clips: [{ id: 'clip', sourceId: 'source', durationFrames: 512, sourceDurationFrames: 512 }],
		sources: [{ id: 'source', frameCount: 512, channelCount: 2 }] });
	let generation = 1;
	let permitted = true;
	let afterPersist = () => {};
	let onUpdate = () => {};
	const events: string[] = [];
	const bodies = new Map<string, { kind: 'native-plugin-state'; bodyId: string; byteLength: number; sha256: string; bytes: Uint8Array }>();
	const controller: TracktionEffectAuthoringController = {
		get project() { return project; },
		getSnapshot: () => ({ selectedTrackId: 'track', selectedClipId: 'clip' }),
		captureProjectGeneration: () => ({ generation, projectId: project.id }),
		assertProjectGeneration: (token) => { if (token.generation !== generation) throw new Error('The project changed.'); },
		actions: { edit: { commit(command) { events.push('commit'); project = applySoundscaperProjectCommand(project, command); return project; } } },
	};
	const admission = createTracktionSavedEffectAdmission();
	const authoring = createTracktionEffectAuthoring(controller, {
		async catalog() { return []; },
		async scan() { return []; },
		async initialize(request) {
			events.push('open');
			assert.deepEqual(request, { installationId, sampleRate: 48_000 });
			return permitted ? { identity, bytes, latencyFrames: 37 } : null;
		},
		async parameters(request) {
			events.push('parameters');
			assert.deepEqual(request.identity, identity);
			return [{ ...gain, value: request.bytes[1] === 99 ? 0.75 : 0.5 }];
		},
		async updateParameters(request) {
			events.push('update');
			assert.deepEqual(request, { identity, bytes, sampleRate: 48_000, changes: [{ index: 0, value: 0.75 }] });
			onUpdate();
			return { bytes: changedBytes, latencyFrames: 64 };
		},
		vendor: {
			async open(request) {
				assert.deepEqual(request.identity, identity);
				events.push('vendor-open');
				return 'vendor-id';
			},
			async close(id, save) {
				assert.equal(id, 'vendor-id');
				events.push(save ? 'vendor-save' : 'vendor-discard');
				return save ? { bytes: changedBytes, latencyFrames: 64 } : null;
			},
		},
	}, { async readNativePluginState(bodyId) { return bodies.get(bodyId) ?? null; },
	async persistNativePluginState(received) {
		events.push('persist');
		const sha256 = createHash('sha256').update(received).digest('hex');
		afterPersist();
		const descriptor = { kind: 'native-plugin-state', bodyId: `native-plugin-state:${sha256}`, byteLength: received.length, sha256 } as const;
		bodies.set(descriptor.bodyId, { ...descriptor, bytes: received });
		return descriptor;
	} }, admission);
	return { get project() { return project; }, authoring, admission, events,
		commit(command: Parameters<typeof applySoundscaperProjectCommand>[1]) { project = applySoundscaperProjectCommand(project, command); },
		allow: (allowed: boolean) => { permitted = allowed; },
		onPersist: (callback: () => void) => { afterPersist = callback; },
		onUpdate: (callback: () => void) => { onUpdate = callback; }, reopen: () => { generation++; } };
}
