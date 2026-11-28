/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareFramescaperVideoTransitionAllocations, snapshotFramescaperProjectCommand } from '../src/framescaper/editor-project-commands.ts';
import { cloneFramescaperProject, validateFramescaperProject } from '../src/framescaper/editor-project.ts';
import * as retimeProject from '../src/framescaper/editor-project-retime.ts';
import * as transitionsProject from '../src/framescaper/editor-project-transitions.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE as PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';
import { prepareFramescaperSelectedVisualAuthoringFinishing } from '../src/framescaper/editor-selected-finishing-visual-authoring-commands.ts';
import { pairProject, view, apply } from './helpers/round7-dissolve-project.ts';

test('the transition and retime models omit the retired project clones', () => {
	assert.equal(Object.hasOwn(transitionsProject, 'cloneFramescaperProjectTransitions'), false);
	assert.equal(Object.hasOwn(retimeProject, 'cloneFramescaperProjectRetime'), false);
});

test('the advertised one-frame dissolve works for ordinary two-frame camera clips', async () => {
	const project = pairProject(2, 2);
	const authoring = view(project);
	const pair = authoring.transitionPairs[0];
	assert.ok(pair);
	assert.equal(pair.maximumDurationFrames, 1);
	const authored = await prepareFramescaperSelectedVisualAuthoringFinishing({
		surface: 'video-transition-dissolve', project,
		request: { fence: authoring.fence, clipId: 'video-clip', operation: 'apply', pairId: pair.id, durationFrames: 1 },
		store: {} as never,
	});
	const prepared = prepareFramescaperVideoTransitionAllocations(PROFILE, project,
		snapshotFramescaperProjectCommand(authored.command), () => 'healthy-transition');
	const updated = apply(project, prepared);
	assert.equal(validateFramescaperProject(PROFILE, updated), true);
	const transitions = updated.tracks.find(({ type }) => type === 'video')?.videoTransitions;
	assert.ok(Array.isArray(transitions));
	const transition: unknown = transitions[0];
	assert.ok(transition && typeof transition === 'object' && 'durationFrames' in transition);
	assert.equal(transition.durationFrames, 1);
	const cloned = cloneFramescaperProject(PROFILE, updated);
	assert.deepEqual(cloned, updated);
	const clonedTransitions = cloned.tracks.find(({ type }) => type === 'video')?.videoTransitions;
	assert.ok(Array.isArray(clonedTransitions));
	assert.notEqual(clonedTransitions[0], transition);
});

test('an ordinary one-frame camera clip does not advertise an impossible proper dissolve', () => {
	const project = pairProject(1, 10);
	const authoring = view(project);
	assert.deepEqual(authoring.transitionPairs, [], 'one-frame outgoing clips cannot retain their own edge before an overlap');
	assert.equal(authoring.selectedPairId, null);
});
