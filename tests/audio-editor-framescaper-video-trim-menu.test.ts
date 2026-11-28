/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import React from 'react';

import type { FrameCanonicalEdgeTrimRequest } from '../src/common/editor/frame-canonical-edge-trim-domain.ts';
import { renderApplicationMenuItem } from '../src/common/editor/ui/application-menu-items.jsx';
import { materializeApplicationMenu } from '../src/common/editor/ui/application-menu-materialization.ts';
import {
	createFramescaperVideoTrimApplicationMenuItems,
	type FramescaperVideoTrimApplicationMenuActions,
	type FramescaperVideoTrimApplicationMenuInput,
	type FramescaperVideoTrimApplicationMenuItem,
} from '../src/common/editor/ui/framescaper-video-trim-application-menu.ts';
import { ENGLISH_COPY } from '../src/common/i18n/catalogs.js';

// The browser build supplies the React global used by the menu JSX.
const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
before(() => { Object.defineProperty(globalThis, 'React', { configurable: true, value: React }); });
after(() => {
	if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
	else Reflect.deleteProperty(globalThis, 'React');
});

const PLAYHEAD_SAMPLE = 38_400;
const REQUESTS = [
	{ activeClipId: 'video-clip', edge: 'left', requestedBoundarySample: PLAYHEAD_SAMPLE },
	{ activeClipId: 'video-clip', edge: 'right', requestedBoundarySample: PLAYHEAD_SAMPLE },
] as const;

test('the retired frame-canonical edge-trim model is absent', async () => {
	const source = new URL('../src/common/editor/ui/framescaper-video-trim-menu-model.ts', import.meta.url);
	await assert.rejects(access(source), { code: 'ENOENT' });
});

test('edge trim controls plan immutable requests and activate with the live playhead', () => {
	let playhead = PLAYHEAD_SAMPLE;
	const planned: FrameCanonicalEdgeTrimRequest[] = [];
	const committed: FrameCanonicalEdgeTrimRequest[] = [];
	const items = edgeItems({ currentPlayheadSample: () => playhead }, {
		planVideoTrim: (request) => { planned.push(request); return { kind: 'transform' }; },
		commitVideoTrim: (request) => { committed.push(request); return request.edge; },
	});
	assert.deepEqual(planned, []);

	const menu = materializeApplicationMenu({ items });
	assert.deepEqual(menu.items.map(({ id, label, disabled }) => ({ id, label, disabled })), [
		{ id: 'trim-left-edge-to-playhead', label: 'Trim left edge to playhead', disabled: false },
		{ id: 'trim-right-edge-to-playhead', label: 'Trim right edge to playhead', disabled: false },
	]);
	assert.deepEqual(planned, REQUESTS);
	assert.ok(Object.isFrozen(menu.items));
	assert.ok(menu.items.every((item) => Object.isFrozen(item)));

	playhead += 1_600;
	assert.deepEqual(menu.items.map((item) => menuControl(item).onClick?.()), ['left', 'right']);
	assert.deepEqual(committed, REQUESTS.map((request) => ({ ...request, requestedBoundarySample: playhead })));
	assert.notEqual(committed[0], committed[1]);
	assert.ok([...planned, ...committed].every((request) => Object.isFrozen(request)));
});

for (const [name, outcomes, disabled] of [
	['right no-op', ['transform', 'noop'], [false, true]],
	['left refusal', ['refuse', 'transform'], [true, false]],
	['no-op and refusal', ['noop', 'refuse'], [true, true]],
] as const) {
	test(`${name} disables exactly the affected controls and removes their activation`, () => {
		const planned: FrameCanonicalEdgeTrimRequest[] = [];
		const items = edgeItems({}, {
			planVideoTrim: (request) => {
				planned.push(request);
				const outcome = request.edge === 'left' ? outcomes[0] : outcomes[1];
				if (outcome === 'refuse') throw new RangeError('composition refuses the trim');
				return { kind: outcome };
			},
		});
		const controls = materializeApplicationMenu({ items }).items.map(menuControl);
		assert.deepEqual(planned, REQUESTS);
		assert.deepEqual(controls.map((control) => control.disabled), disabled);
		assert.deepEqual(controls.map((control) => typeof control.onClick),
			disabled.map((inert) => inert ? 'undefined' : 'function'));
	});
}

test('unwritable, unselected and invalid playhead contexts stay inert without planning', () => {
	for (const context of [
		{ editingBlocked: true },
		{ selectedClipId: null },
		{ selectedClipId: '' },
		{ currentPlayheadSample: () => null },
		{ currentPlayheadSample: () => -1 },
		{ currentPlayheadSample: () => 1.5 },
		{ currentPlayheadSample: () => Number.MAX_SAFE_INTEGER + 1 },
	] satisfies Partial<FramescaperVideoTrimApplicationMenuInput>[]) {
		let plans = 0;
		const items = edgeItems(context, {
			planVideoTrim: () => { plans += 1; return { kind: 'transform' }; },
		});
		for (const item of materializeApplicationMenu({ items }).items) {
			const control = menuControl(item);
			assert.equal(control.disabled, true);
			assert.equal(control.onClick, undefined);
		}
		assert.equal(plans, 0);
	}
});

test('Soundscaper exposes no edge-trim controls and does not consult geometry', () => {
	let reads = 0;
	let plans = 0;
	const items = edgeItems({
		productId: 'soundscaper', currentPlayheadSample: () => { reads += 1; return PLAYHEAD_SAMPLE; },
	}, { planVideoTrim: () => { plans += 1; return { kind: 'transform' }; } });

	assert.deepEqual(materializeApplicationMenu({ items }).items, []);
	assert.equal(reads, 0);
	assert.equal(plans, 0);
});

function edgeItems(
	context: Partial<FramescaperVideoTrimApplicationMenuInput> = {},
	actions: Partial<FramescaperVideoTrimApplicationMenuActions> = {},
) {
	const input = Object.freeze({
		productId: 'framescaper', selectedClipId: 'video-clip', editingBlocked: false,
		currentPlayheadSample: () => PLAYHEAD_SAMPLE, copy: ENGLISH_COPY, ...context,
	});
	return createFramescaperVideoTrimApplicationMenuItems(input, {
		planVideoTrim: unexpectedPort, commitVideoTrim: unexpectedPort,
		planVideoRollRippleTrim: unexpectedPort, commitVideoRollRippleTrim: unexpectedPort,
		buildVideoSlipSlideStepRequest: unexpectedPort, planVideoSlipSlide: unexpectedPort,
		commitVideoSlipSlide: unexpectedPort, planVideoRateStretch: unexpectedPort,
		commitVideoRateStretch: unexpectedPort, ...actions,
	}).filter(({ id }) => id === 'trim-left-edge-to-playhead' || id === 'trim-right-edge-to-playhead');
}

function menuControl(item: Omit<FramescaperVideoTrimApplicationMenuItem, 'resolve'>) {
	const element = renderApplicationMenuItem(item, item.id, { closeMenu: () => undefined });
	return element.props as { readonly disabled: boolean; readonly onClick?: () => unknown };
}

function unexpectedPort(): never {
	assert.fail('An unavailable or unrelated trim action ran.');
}
