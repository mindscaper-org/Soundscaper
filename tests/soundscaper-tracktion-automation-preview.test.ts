/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createTracktionAutomationPreview } from '../src/soundscaper/tracktion-automation-preview.ts';
import type { TracktionProjectCommand } from '../src/soundscaper/tracktion-project-contract.ts';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { buildLegacyTracktionEdit } from '../src/soundscaper/tracktion-legacy-edit.ts';
import { deferred } from './helpers/async-test-control.ts';
import { readTracktionProjectRequest } from '../desktop/tracktion-project-request.ts';

const trackId = '舞台 / "Voice" & \ud800';
const stripId = createHash('sha256').update(JSON.stringify(trackId)).digest('hex');
const gain = { kind: 'strip', strip: { kind: 'track', id: trackId }, parameterId: 'gain' } as const;
const edge = { kind: 'edge', edgeId: trackId, parameterId: 'level' } as const;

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

test('Master gain and pan previews reach Tracktion and clear independently', async () => {
	const sessionId = 'a'.repeat(32);
	const masterGain = { kind: 'strip', strip: { kind: 'master' }, parameterId: 'gain' } as const;
	const masterPan = { ...masterGain, parameterId: 'pan' } as const;
	const seen: TracktionProjectCommand[] = [];
	let drain: Promise<void> | undefined;
	const preview = createTracktionAutomationPreview({
		async request(command) { seen.push(readTracktionProjectRequest(command)); },
	}, () => sessionId, run => drain = run());
	assert.equal(preview.set(sessionId, masterGain, .25), true);
	assert.equal(preview.set(sessionId, masterPan, -.5), true);
	await drain;
	assert.equal(preview.restore(masterPan), true);
	assert.equal(preview.restore(masterGain), true);
	await drain;
	const command = { kind: 'setAutomationPreview', sessionId, stripId: null, stripKind: 'master' } as const;
	assert.deepEqual(seen, [
		{ ...command, parameter: 'gainDb', value: .25 },
		{ ...command, parameter: 'pan', value: -.5 },
		{ ...command, parameter: 'pan', value: null },
		{ ...command, parameter: 'gainDb', value: null },
	]);
	assert.throws(() => readTracktionProjectRequest({ ...command, parameter: 'pan', value: 0, stripId }), /automation preview/u);
	assert.throws(() => readTracktionProjectRequest({ ...command, parameter: 'pan', value: 1.1 }), /automation preview/u);
	assert.throws(() => readTracktionProjectRequest({ ...command, parameter: 'gainDb', value: -.1 }), /automation preview/u);
	assert.throws(() => readTracktionProjectRequest({ ...command, parameter: 'gainDb', value: .5, stripKind: 'mixer-node' }), /automation preview/u);
});

test('the routing override reaches the same hashed edge in the staged Edit and remains distinct from its strip', async () => {
	const base = createSoundscaperProject({ tracks: [{ id: trackId, type: 'audio' }] });
	const edges = base.mixer.edges.map(edge => edge.source.kind === 'track' ? { ...edge, id: trackId, level: 0 } : edge);
	const project = createSoundscaperProject({ ...base, mixer: { ...base.mixer, edges }, automationLanes: [
		{ id: 'route', address: edge, timebase: 'absolute-samples', points: [{ id: 'closed', position: 0, value: 0 }], segments: [] },
	] });
	const { edit } = buildLegacyTracktionEdit(project);
	assert.ok(edit.includes(`<SOUNDSCAPEROUTPUT soundscaperEdgeId="${stripId}">`));
	assert.match(edit, /<DEVICE name="\(default audio output\)"\/>\s*<\/OUTPUTDEVICES>\s*<SOUNDSCAPEROUTPUT/u);
	assert.doesNotMatch(buildLegacyTracktionEdit(base).edit, /SOUNDSCAPEROUTPUT|soundscaperEdgeId/u);

	const seen: TracktionProjectCommand[] = [];
	const sessionId = 'a'.repeat(32);
	const gate = deferred<void>();
	let drain: Promise<void> | undefined;
	const preview = createTracktionAutomationPreview({ async request(command) { seen.push(readTracktionProjectRequest(command)); } },
		() => sessionId, run => drain = gate.promise.then(run));
	assert.equal(preview.set(sessionId, edge, 1), true);
	assert.equal(preview.set(sessionId, gain, .25), true);
	assert.equal(preview.set(sessionId, edge, 0), true);
	gate.resolve();
	await drain;
	assert.deepEqual(seen, [{ kind: 'setRoutingPreview', sessionId, edgeId: stripId, value: 0 },
		{ kind: 'setAutomationPreview', sessionId, stripId, stripKind: 'track', parameter: 'gainDb', value: .25 }]);
	assert.equal(preview.restore(edge), true);
	await drain;
	assert.deepEqual(seen.at(-1), { kind: 'setRoutingPreview', sessionId, edgeId: stripId, value: null });
	assert.throws(() => readTracktionProjectRequest({ ...seen.at(-1), edgeId: trackId }), /routing preview/u);
	assert.throws(() => readTracktionProjectRequest({ ...seen.at(-1), value: 4.1 }), /routing preview/u);
});

test('resonant cutoff and Q previews target their rack instance independently', async () => {
	const effectId = 'Filter / "Voice"';
	const effect = { id: effectId, type: 'lowpass', enabled: true, params: { frequency: 1000, q: .707 } };
	const project = createSoundscaperProject({ tracks: [{ id: trackId, type: 'audio', effects: [effect] }] });
	const { edit } = buildLegacyTracktionEdit(project);
	const filterId = /soundscaperFilterId="([a-f0-9]{64})"/u.exec(edit)?.[1];
	assert.ok(filterId);

	const seen: TracktionProjectCommand[] = [];
	const sessionId = 'b'.repeat(32);
	const gate = deferred<void>();
	let drain: Promise<void> | undefined;
	const preview = createTracktionAutomationPreview({ async request(command) { seen.push(readTracktionProjectRequest(command)); } },
		() => sessionId, run => drain = gate.promise.then(run), ({ effectId: candidate }) => candidate === effectId);
	const cutoff = { kind: 'effect', strip: gain.strip, effectId, parameterId: 'frequency' } as const;
	const q = { ...cutoff, parameterId: 'q' } as const;
	assert.equal(preview.set(sessionId, { ...q, effectId: 'Other filter' }, 2), false);
	assert.equal(preview.set(sessionId, { ...q, elementId: 'band' }, 2), false);
	assert.equal(preview.set(sessionId, cutoff, 270), true);
	assert.equal(preview.set(sessionId, q, 2), true);
	assert.equal(preview.set(sessionId, cutoff, 1500), true);
	gate.resolve();
	await drain;
	const command = { kind: 'setFilterPreview', sessionId, filterId } as const;
	assert.deepEqual(seen, [{ ...command, control: 'frequency', value: 1500 }, { ...command, control: 'q', value: 2 }]);
	assert.equal(preview.restore(q), true);
	await drain;
	assert.deepEqual(seen.at(-1), { ...command, control: 'q', value: null });
	assert.throws(() => readTracktionProjectRequest({ ...command, control: 'slope', value: 12 }), /filter preview/u);
	assert.throws(() => readTracktionProjectRequest({ ...command, control: 'q', value: 31 }), /filter preview/u);
});

test('saved Compressor Touch preview can override and restore an authored threshold without changing settings', async () => {
	const effectId = 'Saved compressor';
	const address = { kind: 'effect', strip: gain.strip, effectId, parameterId: 'threshold' } as const;
	const project = createSoundscaperProject({ tracks: [{ id: trackId, type: 'audio', effects: [
		{ id: effectId, type: 'compressor', enabled: true, params: { threshold: -18 } },
	] }], automationLanes: [{ id: 'threshold', address, timebase: 'absolute-samples',
		points: [{ id: 'initial', position: 0, value: -30 }], segments: [] }] });
	const { edit } = buildLegacyTracktionEdit(project);
	const rackId = /soundscaperRackId="([a-f0-9]{64})"/u.exec(edit)?.[1];
	assert.ok(rackId);
	assert.match(edit, /<SOUNDSCAPERTHRESHOLD>\s*<POINT time="0" value="-30" linear="0"\/>/u);
	const seen: TracktionProjectCommand[] = [];
	const sessionId = 'c'.repeat(32);
	let drain: Promise<void> | undefined;
	const preview = createTracktionAutomationPreview({ async request(command) { seen.push(readTracktionProjectRequest(command)); } },
		() => sessionId, run => drain = run(), ({ effectId: candidate }) => candidate === effectId);
	assert.equal(preview.set(sessionId, { ...address, parameterId: 'makeupGain' }, 0), false);
	assert.equal(preview.set(sessionId, address, -3), true);
	await drain;
	assert.equal(preview.restore(address), true);
	await drain;
	const command = { kind: 'setCompressorPreview', sessionId, rackId, control: 'threshold' } as const;
	assert.deepEqual(seen, [{ ...command, value: -3 }, { ...command, value: null }]);
	assert.throws(() => readTracktionProjectRequest({ ...command, value: 1 }), /[Cc]ompressor preview/u);
	assert.throws(() => readTracktionProjectRequest({ ...command, control: 'makeupGain', value: -4 }), /[Cc]ompressor preview/u);
});
