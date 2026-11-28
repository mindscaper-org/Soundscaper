/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import React from 'react';

import type { FrameCanonicalRollRippleTrimRequest } from '../src/common/editor/frame-canonical-roll-ripple-trim-domain.ts';
import { renderApplicationMenuItem } from '../src/common/editor/ui/application-menu-items.jsx';
import { materializeApplicationMenu } from '../src/common/editor/ui/application-menu-materialization.ts';
import {
	createFramescaperVideoTrimApplicationMenuItems,
	type FramescaperVideoTrimApplicationMenuActions,
	type FramescaperVideoTrimApplicationMenuCopy,
	type FramescaperVideoTrimApplicationMenuInput,
	type FramescaperVideoTrimApplicationMenuItem,
} from '../src/common/editor/ui/framescaper-video-trim-application-menu.ts';

// The menu JSX uses the React global supplied by the browser build.
const priorReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
before(() => { Object.defineProperty(globalThis, 'React', { configurable: true, value: React }); });
after(() => {
	if (priorReact) Object.defineProperty(globalThis, 'React', priorReact);
	else Reflect.deleteProperty(globalThis, 'React');
});

const PLAYHEAD_SAMPLE = 38_400;
const COPY: FramescaperVideoTrimApplicationMenuCopy = {
	trimLeftToPlayhead: 'Trim left edge to playhead',
	trimRightToPlayhead: 'Trim right edge to playhead',
	rollLeftToPlayhead: 'Roll left edge to playhead',
	rollRightToPlayhead: 'Roll right edge to playhead',
	rippleLeftToPlayhead: 'Ripple left edge to playhead',
	rippleRightToPlayhead: 'Ripple right edge to playhead',
	slipSourceEarlierOneFrame: 'Slip source earlier one frame',
	slipSourceLaterOneFrame: 'Slip source later one frame',
	slideClipEarlierOneFrame: 'Slide clip earlier one frame',
	slideClipLaterOneFrame: 'Slide clip later one frame',
	rateStretchLeftToPlayhead: 'Rate stretch left edge to playhead',
	rateStretchRightToPlayhead: 'Rate stretch right edge to playhead',
};
const REQUESTS = [
	{ mode: 'roll', activeClipId: 'video-clip', edge: 'left', requestedBoundarySample: PLAYHEAD_SAMPLE },
	{ mode: 'roll', activeClipId: 'video-clip', edge: 'right', requestedBoundarySample: PLAYHEAD_SAMPLE },
	{ mode: 'ripple', activeClipId: 'video-clip', edge: 'left', requestedBoundarySample: PLAYHEAD_SAMPLE },
	{ mode: 'ripple', activeClipId: 'video-clip', edge: 'right', requestedBoundarySample: PLAYHEAD_SAMPLE },
] as const;

test('the retired roll and ripple menu model is absent', async () => {
	const source = new URL('../src/common/editor/ui/framescaper-roll-ripple-trim-menu-model.ts', import.meta.url);
	await assert.rejects(access(source), { code: 'ENOENT' });
});

test('the four roll and ripple controls plan exact requests and activate with the live playhead', () => {
	let playhead = PLAYHEAD_SAMPLE;
	const planned: FrameCanonicalRollRippleTrimRequest[] = [];
	const committed: FrameCanonicalRollRippleTrimRequest[] = [];
	const items = rollRippleItems({ currentPlayheadSample: () => playhead }, {
		planVideoRollRippleTrim: (request) => { planned.push(request); return { kind: 'transform' }; },
		commitVideoRollRippleTrim: (request) => { committed.push(request); return request.edge; },
	});
	assert.deepEqual(planned, []);

	const menu = materializeApplicationMenu({ items });
	assert.deepEqual(menu.items.map(({ id, label, disabled }) => ({ id, label, disabled })), [
		{ id: 'roll-left-edge-to-playhead', label: COPY.rollLeftToPlayhead, disabled: false },
		{ id: 'roll-right-edge-to-playhead', label: COPY.rollRightToPlayhead, disabled: false },
		{ id: 'ripple-left-edge-to-playhead', label: COPY.rippleLeftToPlayhead, disabled: false },
		{ id: 'ripple-right-edge-to-playhead', label: COPY.rippleRightToPlayhead, disabled: false },
	]);
	assert.deepEqual(planned, REQUESTS);
	assert.ok(Object.isFrozen(menu.items));
	assert.ok(menu.items.every((item) => Object.isFrozen(item)));

	playhead += 1_600;
	assert.deepEqual(menu.items.map((item) => menuControl(item).onClick?.()), ['left', 'right', 'left', 'right']);
	assert.deepEqual(committed, REQUESTS.map((request) => ({ ...request, requestedBoundarySample: playhead })));
	assert.ok([...planned, ...committed].every((request) => Object.isFrozen(request)));
});

test('no-op and refused plans disable only their own controls and have no activation', () => {
	const planned: FrameCanonicalRollRippleTrimRequest[] = [];
	const items = rollRippleItems({}, {
		planVideoRollRippleTrim: (request) => {
			planned.push(request);
			if (request.mode === 'roll' && request.edge === 'right') return { kind: 'noop' };
			if (request.mode === 'ripple' && request.edge === 'left') throw new RangeError('locked suffix');
			return { kind: 'transform' };
		},
	});
	const menu = materializeApplicationMenu({ items });
	assert.deepEqual(planned, REQUESTS);
	assert.deepEqual(menu.items.map((item) => menuControl(item).disabled), [false, true, true, false]);
	assert.equal(menuControl(menu.items[1]!).onClick, undefined);
	assert.equal(menuControl(menu.items[2]!).onClick, undefined);
});

test('invalid trim contexts stay inert without consulting the planner', () => {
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
		const items = rollRippleItems(context, {
			planVideoRollRippleTrim: () => { plans += 1; return { kind: 'transform' }; },
		});
		for (const item of materializeApplicationMenu({ items }).items) {
			assert.equal(menuControl(item).disabled, true);
			assert.equal(menuControl(item).onClick, undefined);
		}
		assert.equal(plans, 0);
	}
});

test('Soundscaper exposes no roll or ripple controls and does not consult geometry', () => {
	let reads = 0;
	let plans = 0;
	const items = rollRippleItems({
		productId: 'soundscaper', currentPlayheadSample: () => { reads += 1; return PLAYHEAD_SAMPLE; },
	}, { planVideoRollRippleTrim: () => { plans += 1; return { kind: 'transform' }; } });
	assert.deepEqual(materializeApplicationMenu({ items }).items, []);
	assert.equal(reads, 0);
	assert.equal(plans, 0);
});

function rollRippleItems(
	context: Partial<FramescaperVideoTrimApplicationMenuInput> = {},
	actions: Partial<FramescaperVideoTrimApplicationMenuActions> = {},
) {
	return createFramescaperVideoTrimApplicationMenuItems({
		productId: 'framescaper', selectedClipId: 'video-clip', editingBlocked: false,
		currentPlayheadSample: () => PLAYHEAD_SAMPLE, copy: COPY, ...context,
	}, {
		planVideoTrim: unexpectedPort, commitVideoTrim: unexpectedPort,
		planVideoRollRippleTrim: unexpectedPort, commitVideoRollRippleTrim: unexpectedPort,
		buildVideoSlipSlideStepRequest: unexpectedPort, planVideoSlipSlide: unexpectedPort,
		commitVideoSlipSlide: unexpectedPort, planVideoRateStretch: unexpectedPort,
		commitVideoRateStretch: unexpectedPort, ...actions,
	}).filter(({ id }) => id.startsWith('roll-') || id.startsWith('ripple-'));
}

function menuControl(item: Omit<FramescaperVideoTrimApplicationMenuItem, 'resolve'>) {
	const element = renderApplicationMenuItem(item, item.id, { closeMenu: () => undefined });
	return element.props as { readonly disabled: boolean; readonly onClick?: () => unknown };
}

function unexpectedPort(): never {
	assert.fail('An unavailable or unrelated trim action ran.');
}
