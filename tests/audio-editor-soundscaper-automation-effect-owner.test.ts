/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEffect } from '../src/common/editor/effects.js';
import { createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { resolveSoundscaperAutomationTarget } from '../src/soundscaper/editor-automation-controller.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';

void test('resolve a track effect lane from its owner without rereading its rack', () => {
	const effectId = 'local-highpass';
	const guide = createEffect('highpass', { id: effectId, params: { frequency: 800, q: 1 } });
	const voice = createEffect('highpass', { id: effectId, params: { frequency: 1_800, q: 1 } });
	const unrelated = Array.from({ length: 128 }, (_, index) => createAudioTrack({ id: `guide-${String(index)}`,
		effects: [guide] }));
	const track = createAudioTrack({ id: 'voice', effects: [voice], locked: true });
	const project = createSoundscaperProject({ id: 'resolve-automation-effect-owner', tracks: [...unrelated, track],
		automationLanes: [{ id: 'voice-cutoff', timebase: 'absolute-samples',
			address: { kind: 'effect', strip: { kind: 'track', id: track.id }, effectId, parameterId: 'frequency' },
			points: [{ id: 'opening', position: 0, value: 1_000 }], segments: [],
		}],
	});
	const expected = resolveSoundscaperAutomationTarget(project, 'voice-cutoff');
	assert.equal(expected?.controlValue, 1_800);
	assert.equal(expected?.locked, true);
	let unrelatedIdReads = 0;
	const observed = { ...project, tracks: project.tracks.map(item => item.id === track.id ? item : new Proxy(item, {
		get(target, property, receiver) {
			if (property === 'id') unrelatedIdReads += 1;
			return Reflect.get(target, property, receiver);
		},
	})) };
	assert.deepEqual(resolveSoundscaperAutomationTarget(observed, 'voice-cutoff', candidate => {
		assert.equal(candidate, observed);
		return validateSoundscaperProject(project);
	}), expected);
	assert.equal(unrelatedIdReads, unrelated.length * 2);
});
