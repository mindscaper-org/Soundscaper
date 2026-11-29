/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { tracktionSavedPluginProject } from '../native/soundscaper-tracktion/tests/saved_effect_fixture.ts';
import { createSoundscaperProjectFeatureCompatibilityService } from '../src/soundscaper/editor-project-feature-compatibility.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { createSoundscaperPlaybackProjectService } from '../src/soundscaper/editor-project-playback.ts';
import { createSoundscaperScapeNativeRuntime } from '../src/soundscaper/editor-scape-native.ts';
import { readTracktionEditorEdit, readTracktionLiveEdit } from '../src/soundscaper/tracktion-editor-edit.ts';
import { stageLegacyTracktionArchive } from '../src/soundscaper/tracktion-legacy-archive.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { createTracktionSavedEffectAdmission } from '../src/soundscaper/tracktion-saved-effect-admission.ts';
import { rewriteScapeManifest } from './helpers/scape-archive-rewrite.js';

test('a bypassed saved effect keeps the ordinary Tracktion timeline and its authored state', async () => {
	const { project, store, stateBody } = await tracktionSavedPluginProject({ bypassed: true });
	try {
		assert.equal(createSoundscaperProjectFeatureCompatibilityService().evaluate(project)?.compatible, true);
		const snapshot = readTracktionLiveEdit(project);
		assert.ok(snapshot);
		assert.doesNotMatch(snapshot.liveEdit.xml, /soundscaperOfflineEffect/u);
		assert.deepEqual(snapshot.project.nativePluginStates[0]?.stateBody, stateBody);
		assert.throws(() => buildLegacyTracktionEdit(project), /plug-in state/u);
	} finally { await store.close(); }
});

test('the desktop inspects and plays an active saved effect when its exact installation is admitted', async () => {
	const { project, store, identity } = await tracktionSavedPluginProject();
	let allowed = true;
	let calls = 0;
	const admission = createTracktionSavedEffectAdmission({
		async checkSavedPlaybackEffects(effects) {
			assert.deepEqual(effects, [{ format: identity.format, stableId: identity.stablePluginId, sha256: identity.binarySha256 }]);
			calls += 1;
			return [allowed];
		},
	});
	const compatibility = createSoundscaperProjectFeatureCompatibilityService(admission.available);
	const runtime = createSoundscaperScapeNativeRuntime({ compatibility, prepareCompatibility: admission.prepare });
	const playback = createSoundscaperPlaybackProjectService({ compatibility, prepareProjectForActivation: admission.prepare });
	const options = { signal: new AbortController().signal };
	try {
		const { blob } = await runtime.exportScapeProject(project, store);
		assert.ok(blob instanceof Blob);
		const report = await runtime.inspectScapeProject(blob, null, options, { retain() {} });
		assert.equal(report.featureRequirementsCompatibility?.compatible, true);
		assert.equal(playback.projectForPlayback(project).project.nativePluginStates[0]?.continuity, 'live');
		allowed = false;
		await playback.prepareProjectForActivation?.(project, options);
		assert.equal(playback.projectForPlayback(project).project.nativePluginStates[0]?.continuity, 'bypass');
		assert.equal(calls, 2);
	} finally { await store.close(); }
});

test('opening on an empty playlist keeps a saved clip effect eligible for later activation', async () => {
	const { project, store, identity } = await tracktionSavedPluginProject();
	try {
		const without = applySoundscaperProjectCommand(project, { type: 'effect/remove', scope: 'track', trackId: 'track', effectId: 'gain' });
		const withClip = applySoundscaperProjectCommand(without, { type: 'native-plugin/bind', operation: 'author', trackId: 'track', clipId: 'clip',
			effect: project.tracks.find(track => track.type === 'audio')?.effects[0], state: project.nativePluginStates[0] });
		const empty = applySoundscaperProjectCommand(withClip, { type: 'track/playlist-create', trackId: 'track', id: 'dry', name: 'Dry',
			originalId: 'wet', originalName: 'Wet', mode: 'empty' });
		let allowed = true;
		let calls = 0;
		const admission = createTracktionSavedEffectAdmission({ async checkSavedPlaybackEffects(effects) {
			assert.deepEqual(effects, [{ format: identity.format, stableId: identity.stablePluginId, sha256: identity.binarySha256 }]);
			calls += 1;
			return [allowed];
		} });
		const compatibility = createSoundscaperProjectFeatureCompatibilityService(admission.available);
		const playback = createSoundscaperPlaybackProjectService({ compatibility });
		const wet = applySoundscaperProjectCommand(empty, { type: 'track/playlist-activate', trackId: 'track', id: 'wet' });
		await admission.prepare(empty);
		assert.equal(calls, 1);
		assert.equal(compatibility.evaluate(empty)?.compatible, true);
		assert.equal(readTracktionEditorEdit(playback.projectForPlayback(wet).project, { renderNativePlugins: true })?.effectInstances.size, 1);

		allowed = false;
		await admission.prepare(empty);
		assert.equal(compatibility.evaluate(empty)?.compatible, true);
		const denied = playback.projectForPlayback(wet);
		assert.equal(denied.project.nativePluginStates[0]?.continuity, 'bypass');
		assert.equal(readTracktionEditorEdit(denied.project)?.effectInstances.size, 0);
		assert.equal(wet.nativePluginStates[0]?.continuity, 'live');
	} finally { await store.close(); }
});

test('a saved installation used only in a session snapshot is admitted once before recall', async () => {
	const { project, store, identity } = await tracktionSavedPluginProject();
	try {
		const recorded = applySoundscaperProjectCommand(project, { type: 'project/snapshot-create', id: 'first', name: 'First', createdAt: '2026-03-01T00:00:00.000Z' });
		const two = applySoundscaperProjectCommand(recorded, { type: 'project/snapshot-create', id: 'second', name: 'Second', createdAt: '2026-03-01T00:00:00.000Z' });
		const without = applySoundscaperProjectCommand(two, { type: 'effect/remove', scope: 'track', trackId: 'track', effectId: 'gain' });
		const requests: unknown[] = [];
		const admission = createTracktionSavedEffectAdmission({ async checkSavedPlaybackEffects(effects) {
			requests.push(...effects);
			return [true];
		} });
		await admission.prepare(without);
		assert.deepEqual(requests, [{ format: identity.format, stableId: identity.stablePluginId, sha256: identity.binarySha256 }]);
		const compatibility = createSoundscaperProjectFeatureCompatibilityService(admission.available);
		const playback = createSoundscaperPlaybackProjectService({ compatibility });
		const restored = applySoundscaperProjectCommand(without, { type: 'project/snapshot-restore', id: 'second' });
		assert.equal(readTracktionEditorEdit(playback.projectForPlayback(restored).project, { renderNativePlugins: true })?.effectInstances.size, 1);
	} finally { await store.close(); }
});

test('a desktop snapshot stages the exact active plug-in state alongside its isolated effect slot', async () => {
	const { project, store, bytes, stateBody: { sha256 } } = await tracktionSavedPluginProject();
	try {
		const render = { renderNativePlugins: true } as const;
		const desktop = createSoundscaperPlaybackProjectService({ renderSavedNativePlugins: true });
		const browser = createSoundscaperPlaybackProjectService();
		assert.equal(desktop.projectForPlayback(project).featureRequirementsReport?.compatible, false);
		assert.equal(desktop.projectForAudioRenderedFallbackDelivery(project).project.nativePluginStates[0]?.continuity, 'live');
		assert.equal(browser.projectForAudioRenderedFallbackDelivery(project).project.nativePluginStates[0]?.continuity, 'bypass');
		assert.equal(readTracktionLiveEdit(project), null);
		const snapshot = readTracktionEditorEdit(project, render);
		assert.ok(snapshot);
		assert.match(snapshot.edit, /type="soundscaperOfflineEffect"/u);
		assert.ok(snapshot.edit.includes(`soundscaperEffectStateSha256="${sha256}"`));
		const { blob } = await createSoundscaperScapeNativeRuntime().exportScapeProject(project, store);
		assert.ok(blob instanceof Blob);
		const staged = new Map<string, Uint8Array>();
		const stage = async (archive: Blob) => await stageLegacyTracktionArchive(archive, {
			async writeFile(path, write, length) {
				const chunks: Uint8Array[] = [];
				await write(async chunk => { chunks.push(chunk); });
				const body = Buffer.concat(chunks);
				assert.equal(body.byteLength, length);
				staged.set(path, new Uint8Array(body));
			},
		}, undefined, undefined, { timelineOnly: true, ...render });
		await stage(blob);
		assert.deepEqual(staged.get(`media/plugin-state-${sha256}.bin`), bytes);
		assert.ok(staged.has('project.tracktionedit'));
		const tampered = await rewriteScapeManifest(blob, (manifest: { assets: { kind: string; sha256: string }[] }) => {
			const asset = manifest.assets.find(entry => entry.kind === 'native-plugin-state');
			assert.ok(asset);
			asset.sha256 = 'f'.repeat(64);
		});
		staged.clear();
		await assert.rejects(stage(tampered), /state descriptor does not match/u);
		assert.equal(staged.has('project.tracktionedit'), false);
	} finally { await store.close(); }
});
