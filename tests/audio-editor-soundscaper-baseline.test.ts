/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createEffect } from '../src/common/editor/effects.js';
import { ProjectReimportRequiredError } from '../src/common/editor/project-schema-identity.ts';
import { editorProjectRuntimeProfileDefinition } from
	'../src/common/editor/project-runtime-profile.ts';
import { editorProjectRuntimeProfilePrerequisiteDefinition } from
	'../src/common/editor/project-runtime-profile-prerequisite.ts';
import {
	SOUNDSCAPER_BASELINE_ENTRY_MODULES,
	SOUNDSCAPER_BASELINE_VERSIONED_BOUNDARIES,
} from '../src/soundscaper/baseline-versioned-boundaries.ts';
import {
	applySoundscaperProjectCommand,
} from '../src/soundscaper/editor-project-commands.ts';
import {
	cloneSoundscaperProject,
	createSoundscaperProject,
	loadSoundscaperProject,
} from '../src/soundscaper/editor-project.ts';
import { createSoundscaperProjectRuntimeSelection } from
	'../src/soundscaper/editor-project-runtime-selection.ts';
import { validateSoundscaperProject } from '../src/soundscaper/editor-project-validation.ts';

const NOW = '2026-08-28T12:00:00.000Z';

test('Soundscaper baseline creates and clones one complete family-qualified authority', () => {
	const project = createSoundscaperProject({
		id: 'soundscaper-baseline',
		title: 'Soundscaper baseline',
		now: NOW,
		tracks: [{ type: 'audio', id: 'voice', name: 'Voice' }],
	});
	assert.equal(project.schemaFamily, 'soundscaper');
	assert.equal(project.schemaVersion, 1);
	assert.deepEqual(project.masteringSequences, []);
	assert.deepEqual(project.nativePluginStates, []);
	assert.deepEqual(project.assistanceAssets, []);
	assert.equal(validateSoundscaperProject(project), true);
	const clone = cloneSoundscaperProject(project);
	assert.deepEqual(clone, project);
	assert.notEqual(clone, project);
	assert.equal(loadSoundscaperProject(project).readOnly, false);
});

test('Soundscaper baseline retires numeric documents and preserves foreign/future custody', () => {
	assert.throws(
		() => loadSoundscaperProject({ schemaVersion: 30 }),
		(error: unknown) => error instanceof ProjectReimportRequiredError
			&& error.code === 'REIMPORT_REQUIRED',
	);
	const current = createSoundscaperProject({ id: 'custody', title: 'Custody', now: NOW });
	const foreign = { ...structuredClone(current), schemaFamily: 'framescaper' as const };
	const foreignLoad = loadSoundscaperProject(foreign);
	assert.equal(foreignLoad.readOnly, true);
	assert.equal(foreignLoad.reason, 'foreign-family');
	assert.deepEqual(foreignLoad.project, foreign);
	const future = { ...structuredClone(current), schemaVersion: 2 };
	const futureLoad = loadSoundscaperProject(future);
	assert.equal(futureLoad.readOnly, true);
	assert.equal(futureLoad.reason, 'newer-schema');
	assert.deepEqual(futureLoad.project, future);
});

test('foreign and future custody never traverses non-identity accessors', () => {
	let traversed = false;
	const foreign = {
		schemaFamily: 'framescaper', schemaVersion: 1,
		get sources() { traversed = true; throw new Error('foreign domain traversed'); },
	};
	const loaded = loadSoundscaperProject(foreign);
	assert.equal(loaded.project, foreign);
	assert.equal(loaded.readOnly, true);
	assert.equal(traversed, false);
	const shell = createSoundscaperProjectRuntimeSelection().projectForRuntimeConsumers(foreign);
	assert.equal(shell.schemaFamily, 'framescaper');
	assert.equal(traversed, false);
});

test('direct baseline commands preserve every product-owned field without predecessor borrowing', () => {
	const project = createSoundscaperProject({
		id: 'command-baseline', title: 'Before', now: NOW,
		tracks: [{ type: 'audio', id: 'voice', name: 'Voice' }],
	});
	const renamed = applySoundscaperProjectCommand(project, {
		type: 'project/rename', title: 'After',
	}, { now: NOW });
	assert.equal(renamed.title, 'After');
	assert.equal(renamed.revision, project.revision + 1);
	assert.deepEqual(renamed.masteringSequences, project.masteringSequences);
	assert.deepEqual(renamed.nativePluginStates, project.nativePluginStates);
	assert.deepEqual(renamed.assistanceAssets, project.assistanceAssets);
	assert.equal(validateSoundscaperProject(renamed), true);
	const runtime = createSoundscaperProjectRuntimeSelection();
	const prerequisite = editorProjectRuntimeProfilePrerequisiteDefinition(
		editorProjectRuntimeProfileDefinition(runtime.runtimeProfile).prerequisite,
	);
	assert.equal(prerequisite.projectSchemaVersion, 1);
	assert.equal(prerequisite.attachedScapeFormatVersion, 1);
});

test('validation reads shared effect descriptor inputs once for multiple lanes of one effect', () => {
	const project = createSoundscaperProject({
		tracks: [{ type: 'audio', id: 'voice', effects: [createEffect('compressor', { id: 'compressor' })] }],
		automationLanes: [
			{ parameterId: 'threshold', value: -24 }, { parameterId: 'ratio', value: 3 },
		].map(({ parameterId, value }) => ({
			id: `lane-${parameterId}`, address: { kind: 'effect', strip: { kind: 'track', id: 'voice' }, effectId: 'compressor', parameterId },
			timebase: 'absolute-samples', points: [{ id: `${parameterId}-point`, position: 0, value }], segments: [],
		})),
	});
	const rateReads = (count: number) => {
		let reads = 0;
		const candidate = new Proxy({ ...project, automationLanes: project.automationLanes.slice(0, count) }, {
			get(target, property, receiver) {
				if (property === 'sampleRate') reads += 1;
				return Reflect.get(target, property, receiver);
			},
		});
		assert.ok(validateSoundscaperProject(candidate));
		return reads;
	};
	assert.equal(rateReads(2), rateReads(1));
});

test('Soundscaper selected entry modules use registered versioned boundaries', async () => {
	const registered = new Set<string>(SOUNDSCAPER_BASELINE_VERSIONED_BOUNDARIES.map(({ module }) => module));
	assert.ok(SOUNDSCAPER_BASELINE_VERSIONED_BOUNDARIES.every(({ reason }) => reason.length >= 16));
	for (const file of SOUNDSCAPER_BASELINE_ENTRY_MODULES) {
		const source = await readFile(new URL(`../src/soundscaper/${file}`, import.meta.url), 'utf8');
		for (const [, module] of source.matchAll(/(?:from\s+|import\()['"](\.\/[^'"]*-v\d+[^'"]*)['"]/gu)) {
			assert.ok(module && registered.has(module), `${file} imports unregistered ${module}`);
		}
	}
});
