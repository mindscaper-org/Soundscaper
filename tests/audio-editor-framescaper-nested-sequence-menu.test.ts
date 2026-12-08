/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { createMenuActionFixture } from './helpers/application-menu-fixture.ts';

import {
	createFramescaperNestedSequenceMenuItems, createNestedSequenceEdit,
	nestedSequenceFrameAtPlayhead, readFramescaperNestedSequenceOptions,
} from '../src/common/editor/ui/framescaper-nested-sequence-menu.ts';
import { layoutPrimaryNestedSequenceLane } from '../src/common/editor/ui/timeline/FramescaperNestedSequenceLane.tsx';
import type { FramescaperProjectCommandSequence } from '../src/framescaper/editor-project-sequence-subsequence.ts';
import createApplicationMenus from '../src/common/editor/ui/application-menus.js';
import { createWorkspaceApplicationMenus } from '../src/common/editor/ui/workspace/workspace-application-menu-runtime.js';
import { WORKSPACE_PANEL_IDS } from '../src/common/editor/ui/workspace/workspace-panel-model.ts';
import { createFramescaperSequenceActionsSequence } from '../src/framescaper/editor-project-sequence-sequence-actions.ts';
import { createFramescaperProject } from '../src/framescaper/editor-project.ts';
import { FRAMESCAPER_PROJECT_RUNTIME_PROFILE } from '../src/framescaper/editor-project-runtime-profile.ts';

const COPY = Object.freeze({
	nestedSequences: 'Nested sequences',
	createSequence: 'Create shared sequence',
	addNestedSequence: 'Add nested placement',
	updateNestedSequence: 'Move nested sequence',
	removeNestedSequence: 'Remove nested sequence',
	deleteSequence: 'Delete shared sequence',
	sharedSequenceDefaultName: 'Shared sequence {number}',
});

test('Framescaper opens sequence and placement dialogs and localizes the durable default name', () => {
	const calls: unknown[] = [];
	const opened: string[] = [];
	const items = createFramescaperNestedSequenceMenuItems({
		productId: 'framescaper', project: project(), editingBlocked: false,
		copy: { ...COPY, sharedSequenceDefaultName: 'Gemeinsame Sequenz {number}' },
	}, { execute: (command) => calls.push(command), open: (operation) => { opened.push(operation); } });
	assert.ok(items);
	assert.equal(items.id, 'nested-sequences');
	assert.equal(items.label, 'Nested sequences');
	assert.deepEqual(items.items.map(({ id, disabled }) => ({ id, disabled })), [
		{ id: 'nested-sequence-create', disabled: false },
		{ id: 'nested-sequence-add', disabled: false },
		{ id: 'nested-sequence-update', disabled: false },
		{ id: 'nested-sequence-remove', disabled: false },
		{ id: 'nested-sequence-delete', disabled: true },
	]);
	for (const item of items.items) item.onClick();
	assert.deepEqual(calls, [
		{
			type: 'sequence/create',
			sequence: {
				id: 'shared-sequence-1', name: 'Gemeinsame Sequenz 1', rate: { num: 30, den: 1 },
				dropFrame: false,
				startTimecode: { negative: false, hours: 0, minutes: 0, seconds: 0, frames: 0 },
				trackIds: [], trackNodes: [],
			},
		},
	]);
	assert.deepEqual(opened, ['add', 'update', 'remove']);
	assert.equal(Object.isFrozen(items), true);
	assert.equal(Object.isFrozen(items.items), true);
});

test('a fresh Framescaper project can create its first secondary sequence while unsafe state stays inert', () => {
	const calls: unknown[] = [];
	assert.equal(createFramescaperNestedSequenceMenuItems({
		productId: 'soundscaper', project: project(), editingBlocked: false, copy: COPY,
	}, { execute: (command) => calls.push(command), open: () => assert.fail('disabled dialog') }), null);
	const fresh = {
		...project(), sequences: [sequence('main', 30)], subsequences: [],
	};
	const freshItems = createFramescaperNestedSequenceMenuItems({
		productId: 'framescaper', project: fresh, editingBlocked: false, copy: COPY,
	}, { execute: (command) => calls.push(command), open: () => assert.fail('disabled dialog') });
	assert.ok(freshItems);
	assert.deepEqual(freshItems.items.map(({ id, disabled }) => ({ id, disabled })), [
		{ id: 'nested-sequence-create', disabled: false },
		{ id: 'nested-sequence-add', disabled: true },
		{ id: 'nested-sequence-update', disabled: true },
		{ id: 'nested-sequence-remove', disabled: true },
		{ id: 'nested-sequence-delete', disabled: true },
	]);
	freshItems.items[0]?.onClick();
	assert.equal((calls[0] as { type?: unknown }).type, 'sequence/create');

	for (const [name, value] of [
		['blocked', project()],
		['malformed', {}],
	] as const) {
		const items = createFramescaperNestedSequenceMenuItems({
			productId: 'framescaper', project: value, editingBlocked: name === 'blocked', copy: COPY,
		}, { execute: (command) => calls.push(command), open: () => assert.fail('disabled dialog') });
		assert.ok(items, name);
		assert.equal(items.items.every(({ disabled }) => disabled), true, name);
		for (const item of items.items) item.onClick();
	}
	assert.equal(calls.length, 1);
});

test('explicit targets and frame ranges determine the nested edits', () => {
	const fixture = project();
	const extra = {
		...fixture,
		sequences: [...fixture.sequences as unknown[], sequence('alternate', 24), {
			...sequence('mixed', 30), rate: { num: 30_000, den: 1_001 },
		}],
		subsequences: [...fixture.subsequences as Record<string, unknown>[], {
			...(fixture.subsequences as Record<string, unknown>[])[0], id: 'later', sequenceStartFrame: 90,
		}],
	};
	const options = readFramescaperNestedSequenceOptions(extra);
	assert.ok(options);
	const start = nestedSequenceFrameAtPlayhead(options, 48_001);
	assert.equal(start, 30);
	assert.deepEqual(createNestedSequenceEdit(options, 'add', 'alternate', String(start), '31'), {
		command: { type: 'subsequence/add', subsequence: {
			id: 'nested-main-alternate-1', sequenceId: 'main', sourceSequenceId: 'alternate',
			sequenceStartFrame: 30, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 24,
		} },
		alignedDuration: 30,
	});
	assert.equal(createNestedSequenceEdit(options, 'add', 'mixed', '30', '30')?.alignedDuration, 1001);
	assert.deepEqual(createNestedSequenceEdit(options, 'update', 'later', '120', '')?.command, {
		type: 'subsequence/update', subsequenceId: 'later', changes: { sequenceStartFrame: 120 },
	});
	assert.deepEqual(createNestedSequenceEdit(options, 'remove', 'later', '', '')?.command, {
		type: 'subsequence/remove', subsequenceId: 'later',
	});
	assert.equal(createNestedSequenceEdit(options, 'update', 'later', '90', ''), null);
	assert.equal(createNestedSequenceEdit(options, 'add', 'missing', '30', '30'), null);
	assert.equal(createNestedSequenceEdit(options, 'delete', 'shared', '', ''), null);
	assert.deepEqual(createNestedSequenceEdit(options, 'delete', 'mixed', '', '')?.command, {
		type: 'sequence/delete', sequenceId: 'mixed',
	});
});

test('a placement beyond the transport sample grid stays editable without preventing timeline layout', () => {
	const base = project();
	const [placement] = base.subsequences as Record<string, unknown>[];
	const options = readFramescaperNestedSequenceOptions({
		...base, subsequences: [placement, { ...placement, id: 'far-away', sequenceStartFrame: Number.MAX_SAFE_INTEGER - 30 }],
	});
	assert.ok(options);
	assert.deepEqual(layoutPrimaryNestedSequenceLane(options)?.items.map(({ occurrence }) => occurrence.id), ['nested-existing']);
	assert.deepEqual(createNestedSequenceEdit(options, 'update', 'far-away', '90', '')?.command, {
		type: 'subsequence/update', subsequenceId: 'far-away', changes: { sequenceStartFrame: 90 },
	});
});

test('the existing Tracks submenu opens the scoped authoring dialog only in Framescaper', () => {
	const calls: unknown[] = [];
	const requested: unknown[] = [];
	const controller = {
		getTelemetrySnapshot: () => ({ positionFrame: 48_000 }),
		actions: { sequences: { createSequence: (value: unknown) => calls.push(value) } },
	};
	const input = workspaceInput('framescaper', controller, {
		setDialog: (type: unknown) => { calls.push(type); },
		setDialogValue: (request: unknown) => { requested.push(request); },
	});
	const menus = createWorkspaceApplicationMenus(input);
	const nested = menuItem(menus, 'nested-sequences');
	assert.equal(menuItem(topLevelMenu(menus, 'tracks').items ?? [], 'nested-sequences'), nested);
	for (const item of nested.items ?? []) item.onClick?.();
	assert.deepEqual(calls, [
		{
			id: 'shared-sequence-1', name: 'Shared sequence 1', rate: { num: 30, den: 1 },
			dropFrame: false,
			startTimecode: { negative: false, hours: 0, minutes: 0, seconds: 0, frames: 0 },
			trackIds: [], trackNodes: [],
		},
		'nested-sequence', 'nested-sequence', 'nested-sequence',
	]);
	assert.deepEqual(requested, ['add', 'update', 'remove'].map((operation) => ({
		operation, playhead: 48_000, projectSession: JSON.stringify(['nested-menu', null]),
	})));
	assert.equal(findMenuItem(
		createApplicationMenus(applicationMenuInput('soundscaper')), 'nested-sequences',
	), null);
});

test('the File menu creates one strict browser intent and delegates desktop fallback without schema flipping', async () => {
	const assigned: string[] = [];
	const previousLocation = Reflect.get(globalThis, 'location');
	Reflect.set(globalThis, 'location', { assign: (value: string) => assigned.push(value) });
	try {
		const prepared: string[] = [];
		const browser = workspaceInput('framescaper', {
			actions: { project: {
				prepareHandoff: async (expected: { projectId: string; revision: number }) => {
					prepared.push(`${expected.projectId}:${String(expected.revision)}`);
					return { projectId: 'nested-menu', revision: 0 };
				},
				saveCrossProductCopy: async () => assert.fail('browser must use its transfer page'),
			} },
		}) as never as Record<string, unknown>;
		browser.crossProductHandoffAvailable = true;
		await menuItem(createWorkspaceApplicationMenus(browser as never), 'switch-product').onClick?.();
		assert.deepEqual(prepared, ['nested-menu:0']);
		assert.equal(assigned.length, 1);
		const launched = new URL(assigned[0], 'https://framescaper.org');
		assert.equal(launched.pathname, '/transfer/send/');
		const intent = JSON.parse(launched.searchParams.get('handoff') ?? '{}') as Record<string, unknown>;
		assert.equal((intent.source as { schemaFamily?: unknown }).schemaFamily, 'framescaper');
		assert.equal((intent.destination as { schemaFamily?: unknown }).schemaFamily, 'soundscaper');
		assert.equal(intent.sourceRevision, 0);
		assert.equal(findMenuItem(createWorkspaceApplicationMenus(browser as never), 'cancel-switch-product'), null);

		const changed = workspaceInput('framescaper', {
			actions: { project: {
				prepareHandoff: async () => ({ projectId: 'nested-menu', revision: 1 }),
				saveCrossProductCopy: async () => assert.fail('browser must use its transfer page'),
			} },
		}) as never as Record<string, unknown>;
		changed.crossProductHandoffAvailable = true;
		await assert.rejects(
			Promise.resolve(menuItem(createWorkspaceApplicationMenus(changed as never), 'switch-product').onClick?.()),
			/project changed while preparing/iu,
		);
		assert.equal(assigned.length, 1, 'a changed snapshot must not navigate to the transfer route');

		const saved: unknown[] = [];
		let copyActive = true;
		let cancelled = 0;
		const desktop = workspaceInput('framescaper', {
			actions: { project: {
				prepareHandoff: async () => assert.fail('desktop preparation belongs to the action'),
				saveCrossProductCopy: async (value: unknown) => { saved.push(value); },
				cancelCrossProductCopy: () => { cancelled += 1; copyActive = false; },
				crossProductCopyActive: () => copyActive,
			} },
		}) as never as Record<string, unknown>;
		desktop.crossProductHandoffAvailable = true;
		desktop.fileService = { isDesktop: true };
		desktop.desktopHostRuntime = null;
		const desktopMenus = createWorkspaceApplicationMenus(desktop as never);
		await menuItem(desktopMenus, 'switch-product').onClick?.();
		assert.equal(saved.length, 1);
		assert.equal((saved[0] as { destination: { schemaFamily: string } }).destination.schemaFamily, 'soundscaper');
		const cancel = menuItem(desktopMenus, 'cancel-switch-product');
		assert.equal(cancel.resolve?.().disabled, false);
		await cancel.onClick?.();
		assert.equal(cancelled, 1);
		assert.equal(cancel.resolve?.().disabled, true);
	} finally {
		if (previousLocation === undefined) Reflect.deleteProperty(globalThis, 'location');
		else Reflect.set(globalThis, 'location', previousLocation);
	}
});

test('the product action owner snapshots strict exact commands before execution', () => {
	const calls: unknown[] = [];
	const actions = createFramescaperSequenceActionsSequence((command: FramescaperProjectCommandSequence) => calls.push(command));
	const subsequence = {
		id: 'nested', sequenceId: 'main', sourceSequenceId: 'shared',
		sequenceStartFrame: 0, sequenceFrameCount: 30, sourceInFrame: 0, sourceFrameCount: 24,
	};
	const shared = sequence('shared', 24);
	actions.createSequence(shared);
	actions.addNested(subsequence);
	subsequence.sequenceStartFrame = 90;
	actions.updateNested('nested', { sequenceStartFrame: 60 });
	actions.removeNested('nested');
	actions.deleteSequence('shared');
	assert.deepEqual(calls, [
		{ type: 'sequence/create', sequence: shared },
		{ type: 'subsequence/add', subsequence: { ...subsequence, sequenceStartFrame: 0 } },
		{ type: 'subsequence/update', subsequenceId: 'nested', changes: { sequenceStartFrame: 60 } },
		{ type: 'subsequence/remove', subsequenceId: 'nested' },
		{ type: 'sequence/delete', sequenceId: 'shared' },
	]);
	assert.throws(() => actions.createSequence({ ...shared, surprise: true }), /unsupported field|exact/iu);
	assert.throws(() => actions.createSequence({ ...shared, trackIds: ['occupied'] }), /empty/iu);
	assert.throws(() => actions.addNested({ ...subsequence, surprise: true }), /unsupported field/iu);
	assert.throws(() => actions.updateNested('nested', {}), /must not be empty/iu);
	assert.throws(() => actions.updateNested('nested', { sequenceFrameCount: 0 }), /safe integer/iu);
	assert.throws(() => actions.removeNested(''), /non-empty/iu);
	assert.throws(() => actions.deleteSequence(''), /non-empty/iu);
});

function project(): Record<string, unknown> {
	return createFramescaperProject(FRAMESCAPER_PROJECT_RUNTIME_PROFILE, {
		id: 'nested-menu', title: 'Nested menu', now: '2026-08-28T00:00:00.000Z',
		sampleRate: 48_000, loop: { enabled: false }, snap: { enabled: false, division: 'samples' },
		primarySequenceId: 'main',
		sequences: [
			sequence('main', 30),
			sequence('shared', 24),
		],
		subsequences: [{
			id: 'nested-existing', sequenceId: 'main', sourceSequenceId: 'shared',
			sequenceStartFrame: 30, sequenceFrameCount: 30,
			sourceInFrame: 0, sourceFrameCount: 24,
		}],
	});
}

function sequence(id: string, rate: number): Record<string, unknown> {
	return {
		id, name: id === 'main' ? 'Main sequence' : 'Shared sequence',
		rate: { num: rate, den: 1 }, dropFrame: false,
		startTimecode: { negative: false, hours: 0, minutes: 0, seconds: 0, frames: 0 },
		trackIds: [], trackNodes: [],
	};
}

interface MenuItem {
	readonly id?: unknown;
	readonly items?: readonly MenuItem[];
	readonly onClick?: () => unknown;
	readonly resolve?: () => Readonly<{ readonly disabled: boolean }>;
}

function workspaceInput(productId: string, controller: object, overrides: Record<string, unknown> = {}) {
	return new Proxy({
		...applicationMenuInput(productId), controller,
		fileService: { isDesktop: false }, parityRuntime: { actions: null },
		run: (operation: () => unknown) => operation(),
		...overrides,
	}, {
		get(target, property, receiver) {
			return Reflect.has(target, property)
				? Reflect.get(target, property, receiver)
				: () => undefined;
		},
	}) as unknown as Parameters<typeof createWorkspaceApplicationMenus>[0];
}

function applicationMenuInput(productId: string) {
	const nestedProject = project();
	return {
		productId, aboutLabel: 'About', capabilities: {}, locale: 'en', copy: copyValues(),
		project: nestedProject, snapshot: {
			selectedTrackId: null,
			preferences: {
				workspace: {
					activeId: 'video-editor', custom: [],
					panels: Object.fromEntries(WORKSPACE_PANEL_IDS.map((id) => [id, { visible: false }])),
				},
				view: {},
			},
			history: { canUndo: false, canRedo: false, hasClipboard: false },
			effects: { selectionTypes: [], canRepeatLast: false },
		},
		blocked: false, editBlocked: false, handoffBlocked: false, showArmControls: false,
		recordLabel: '', selectionActive: false, selectedClip: null, durationFrames: 0,
		effectsPanelOpen: false, projectBinEffectivelyOpen: false, uiFlags: {}, actionRuntime: null,
		actions: actionPorts(),
	};
}

function actionPorts(): object {
	return createMenuActionFixture();
}

function copyValues(): object {
	return new Proxy(COPY, {
		get(target, property, receiver) {
			return Reflect.has(target, property)
				? Reflect.get(target, property, receiver)
				: String(property);
		},
	});
}

function topLevelMenu(values: unknown, id: string): MenuItem {
	const item = (values as readonly MenuItem[]).find(({ id: candidate }) => candidate === id);
	assert.ok(item);
	return item;
}

function menuItem(values: unknown, id: string): MenuItem {
	const item = findMenuItem(values, id);
	assert.ok(item, `Missing menu item ${id}.`);
	return item;
}

function findMenuItem(values: unknown, id: string): MenuItem | null {
	for (const item of values as readonly MenuItem[]) {
		if (item.id === id) return item;
		const nested = item.items ? findMenuItem(item.items, id) : null;
		if (nested) return nested;
	}
	return null;
}
