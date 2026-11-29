/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createTracktionAutomationPreview } from '../src/soundscaper/tracktion-automation-preview.ts';
import type { TracktionProjectCommand } from '../src/soundscaper/tracktion-project-contract.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { deferred } from './helpers/async-test-control.ts';

const trackId = '舞台 / "Voice" & \ud800';
const stripId = createHash('sha256').update(JSON.stringify(trackId)).digest('hex');
const gain = { kind: 'strip', strip: { kind: 'track', id: trackId }, parameterId: 'gain' } as const;

test('the staged Edit uses the same bounded strip identity for an arbitrary project ID', () => {
	const project = createSoundscaperProject({ tracks: [{ id: trackId, type: 'audio' }] });
	const { edit } = buildLegacyTracktionEdit(project);
	assert.ok(edit.includes(`soundscaperStripId="${stripId}"`));
	assert.ok(!edit.includes(trackId));
});

test('a cancelled gesture coalesces queued fader values and clears the live override', async () => {
	const started = deferred<void>();
	const release = deferred<void>();
	const seen: TracktionProjectCommand[] = [];
	const request = async (command: TracktionProjectCommand) => {
		seen.push(command);
		if (seen.length === 1) { started.resolve(); await release.promise; }
	};
	let drain: Promise<void> | undefined;
	const preview = createTracktionAutomationPreview({ request }, () => 'first', run => drain = run());
	assert.equal(preview.set('first', gain, .5), true);
	await started.promise;
	preview.set('first', gain, .75);
	preview.set('first', gain, .9);
	assert.equal(preview.restore(gain), true);
	release.resolve();
	await drain;
	assert.deepEqual(seen, [.5, null].map(value => ({ kind: 'setAutomationPreview', sessionId: 'first', stripId, stripKind: 'track', parameter: 'gainDb', value })));
});

test('preview values queued for a replaced Tracktion session are discarded', async () => {
	let sessionId = 'first';
	const gate = deferred<void>();
	const seen: TracktionProjectCommand[] = [];
	const request = async (command: TracktionProjectCommand) => { seen.push(command); };
	let drain: Promise<void> | undefined;
	const preview = createTracktionAutomationPreview({ request }, () => sessionId, run => drain = gate.promise.then(run));
	preview.set(sessionId, gain, .3);
	preview.clearAll();
	sessionId = 'second';
	preview.set(sessionId, gain, .6);
	gate.resolve();
	await drain;
	assert.deepEqual(seen, [{ kind: 'setAutomationPreview', sessionId: 'second', stripId, stripKind: 'track', parameter: 'gainDb', value: .6 }]);
});
