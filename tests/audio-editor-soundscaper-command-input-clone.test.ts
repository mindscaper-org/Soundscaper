/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createSoundscaperProject } from '../src/soundscaper/editor-project.ts';
import { applySoundscaperProjectFoundationCommand } from '../src/soundscaper/editor-project-command-foundation.ts';
import { applySoundscaperProjectCommand } from '../src/soundscaper/editor-project-commands.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';
import type { AudioEditorCommand } from '../src/common/editor/commands/protocol.ts';
import { createAudioClip, createAudioSource, createAudioTrack } from '../src/common/editor/project-media-factory.ts';
import { assertPcmChannelsEqual } from './helpers/assert-pcm-samples.ts';
import { audioRenderCustody } from './helpers/audio-render-custody.ts';
import { clipboardProject } from './helpers/clipboard-source-custody.ts';

test('inherited commands clone their mutation draft without cloning the untouched input authority', () => {
	for (const command of [
		{ type: 'project/rename', title: 'Renamed' },
		{ type: 'selection/set', startFrame: 10, endFrame: 20 },
		{ type: 'master/update', changes: { gain: 0.5 } },
	] satisfies AudioEditorCommand[]) {
		const project = createSoundscaperProject();
		const prior = structuredClone(project);
		const clone = globalThis.structuredClone;
		let inputClones = 0;
		globalThis.structuredClone = <Value>(value: Value, options?: StructuredSerializeOptions): Value => {
			if (value === project) inputClones++;
			return clone(value, options);
		};
		try {
			const result = applySoundscaperProjectFoundationCommand(project, command, { now: '2026-10-06T00:00:00Z' });
			assert.equal(inputClones, 0);
			assert.deepEqual(project, prior);
			assert.notEqual(result, project);
			assert.equal(result.revision, project.revision + 1);
		} finally { globalThis.structuredClone = clone; }
	}
});

test('failed inherited commands leave the original nested authority unchanged', () => {
	const project = createSoundscaperProject();
	const prior = structuredClone(project);
	assert.throws(() => applySoundscaperProjectFoundationCommand(project,
		{ type: 'selection/set', startFrame: 0, endFrame: 10, trackIds: ['missing'] }));
	assert.deepEqual(project, prior);
});

test('ordinary Soundscaper edits admit the opening document once', context => {
	const project = createSoundscaperProject();
	const descriptor = Object.getOwnPropertyDescriptor;
	let openingReads = 0;
	const inspect = context.mock.method(Object, 'getOwnPropertyDescriptor', (owner: object, key: PropertyKey) => {
		// A full project traversal reads this collection, while an inherited rename does not.
		if (owner === project && key === 'masteringSequences') openingReads += 1;
		return descriptor(owner, key);
	});
	assert.ok(validateSoundscaperProject(project));
	const readsPerValidation = openingReads;
	assert.ok(readsPerValidation > 0);
	openingReads = 0;
	const next = applySoundscaperProjectCommand(project, { type: 'project/rename', title: 'Edited title' });
	inspect.mock.restore();
	assert.equal(next.title, 'Edited title');
	assert.equal(next.revision, project.revision + 1);
	assert.equal(openingReads, readsPerValidation);
});

test('inherited metadata edits publish detached immutable capability declarations', () => {
	const project = createSoundscaperProject();
	const result = applySoundscaperProjectFoundationCommand(project,
		{ type: 'metadata/update', changes: { tags: { $soundscaperOpaqueBinary: 'Editor credit' } } });
	const { featureRequirements } = result;
	assert.equal(result.metadata.tags.$soundscaperOpaqueBinary, 'Editor credit');
	assert.equal(project.metadata.tags.$soundscaperOpaqueBinary, undefined);
	assert.notEqual(featureRequirements, project.featureRequirements);
	const requirement = featureRequirements.requirements.find(row => row.id === 'soundscaper.literal-json-keys');
	assert.ok(requirement);
	assert.ok(Object.isFrozen(requirement));
	assert.ok(Object.isFrozen(featureRequirements.requirements));
	assert.ok(Object.isFrozen(featureRequirements));
});

test('empty nested batches preserve the untouched input even when it is frozen', () => {
	const project = Object.freeze(createSoundscaperProject());
	const features = project.featureRequirements;
	const result = applySoundscaperProjectFoundationCommand(project,
		{ type: 'batch', commands: [{ type: 'batch', commands: [] }] });
	assert.equal(result, project);
	assert.equal(project.featureRequirements, features);
});

void test('renaming a reopened project skips serializing the old and new copies just to detect a change', async context => {
	const fixture = await audioRenderCustody(context);
	const pcm = Float32Array.of(0.125, -0, -0.5, 0.375);
	const source = createAudioSource({ id: 'voice', frameCount: pcm.length, channelCount: 1 });
	const clip = createAudioClip({ id: 'line', sourceId: source.id, durationFrames: pcm.length });
	const authored = createSoundscaperProject({ id: 'rename-reopened', title: 'Voice session', sources: [source], clips: [clip],
		tracks: [createAudioTrack({ id: 'dialogue', clipIds: [clip.id] })] });
	const project = createSoundscaperProject({ ...authored, metadata: { ...authored.metadata, comments: 'Cue notes Ω 🎙 '.repeat(2_048) } });
	await fixture.open(project, new Map([[source.id, [pcm]]]));
	const original = clipboardProject(fixture.controller.project);
	const expected = await fixture.render(pcm.length);

	const stringify = JSON.stringify;
	let serialized = 0;
	let bytes = 0;
	const probe = context.mock.method(JSON, 'stringify', (value: unknown, ...options: unknown[]): unknown => {
		const result: unknown = Reflect.apply(stringify, JSON, [value, ...options]);
		if (typeof result === 'string' && value && typeof value === 'object' && 'id' in value && value.id === project.id
			&& new Error().stack?.includes('at applyPreparedSoundscaperProjectFoundationCommand')) {
			serialized += 1;
			bytes += Buffer.byteLength(result);
		}
		return result;
	});
	try { await fixture.controller.actions.project.rename('Dialogue précis'); }
	finally { probe.mock.restore(); }
	const edited = clipboardProject(fixture.controller.project);
	assert.equal(edited.title, 'Dialogue précis');
	assert.equal(edited.revision, original.revision + 1);
	assert.deepEqual(edited.metadata, original.metadata);
	assert.deepEqual(edited.clips, original.clips);
	assertPcmChannelsEqual(await fixture.render(pcm.length), expected, 'mix after project rename');
	assert.strictEqual(applySoundscaperProjectCommand(edited, { type: 'project/rename', title: edited.title }), edited);
	context.diagnostic(`${String(serialized)} serialized documents and ${String(bytes)} bytes for a project title edit`);
	assert.deepEqual({ serialized, bytes }, { serialized: 0, bytes: 0 });
});
