/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { legacySoundscaperArchive } from '../native/soundscaper-tracktion/tests/legacy_project_fixture.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { stageLegacyTracktionArchive } from '../src/soundscaper/tracktion-legacy-archive.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { rewriteScapeManifest } from './helpers/scape-archive-rewrite.js';

test('the Tracktion archive converter checks the PCM digest before writing an Edit', async () => {
	const original = await legacySoundscaperArchive();
	const corrupt = await rewriteScapeManifest(original, (manifest: { assets: { sha256: string }[] }) => {
		manifest.assets[0]!.sha256 = '0'.repeat(64);
	});
	const files: string[] = [];
	await assert.rejects(stageLegacyTracktionArchive(corrupt, {
		async writeFile(path, write) {
			files.push(path);
			await write(async () => {});
		},
	}), /SHA-256 verification/u);
	assert.deepEqual(files, ['media/00000000000000000000000000000001.wav']);
});

test('Tracktion uses denominator pulses and resolves musical clips and pan across a held tempo change', () => {
	const project = createSoundscaperProject({
		sampleRate: 48_000,
		tempoMap: { mode: 'musical', events: [
			{ id: 'start', beat: 0, bpm: 120 },
			{ id: 'slower', beat: { num: 19, den: 4 }, bpm: 90 },
		] },
		signatureMap: { events: [
			{ id: 'simple', bar: 0, numerator: 4, denominator: 4 },
			{ id: 'compound', bar: 1, numerator: 6, denominator: 8 },
			{ id: 'triple', bar: 2, numerator: 3, denominator: 4 },
		] },
		sources: [{ id: 'tone', frameCount: 19_200, channelCount: 1 }],
		clips: [{ id: 'clip', sourceId: 'tone', sourceDurationFrames: 19_200, durationFrames: 19_200,
			anchor: 'musical', musicalExtent: 'fixedSamples', musicalStartBeat: { num: 19, den: 4 } }],
		tracks: [{ id: 'track', type: 'audio', clipIds: ['clip'] }],
		automationLanes: [{
			id: 'pan', address: { kind: 'strip', strip: { kind: 'track', id: 'track' }, parameterId: 'pan' },
			timebase: 'musical-beats', points: [{ id: 'left', position: { num: 4, den: 1 }, value: -1 },
				{ id: 'right', position: { num: 7, den: 1 }, value: 1 }],
			segments: [{ kind: 'linear' }],
		}],
	});
	const { edit } = buildLegacyTracktionEdit(project);
	assert.match(edit, /<TEMPO startBeat="5.5" bpm="90" curve="1"\/>/u);
	assert.match(edit, /<TIMESIG startBeat="10" numerator="3" denominator="4"\/>/u);
	assert.match(edit, /<AUDIOCLIP [^>]* start="2.375" length="0.4"[^>]* sync="0"/u);
	assert.match(edit, /<POINT t="2.375" v="-0.5" c="0"\/>/u);
	assert.match(edit, /<POINT t="3.875" v="1" c="1"\/>/u);
	assert.equal(project.clips[0]?.timelineStartFrame, undefined);
});
