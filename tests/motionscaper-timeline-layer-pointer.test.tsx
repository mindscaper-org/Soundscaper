/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import MotionTimelineLayerRow from '../src/common/editor/ui/motionscaper/MotionTimelineLayerRow.tsx';
import { motionscaperCopy } from '../src/common/editor/ui/motionscaper/motionscaper-copy.ts';
import { createMotionLayer } from '../src/motionscaper/editor-project.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

test('timeline layer drag can only be moved, released or cancelled by its owning pointer', async () => {
	const dom = installReactTestDom();
	const root = createRoot(dom.container as unknown as Element);
	const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
	const scope = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previousAct = scope.IS_REACT_ACT_ENVIRONMENT;
	scope.IS_REACT_ACT_ENVIRONMENT = true;
	Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
	const captures: number[] = [], moves: number[] = [];
	const layer = createMotionLayer({ id: 'plate', name: 'Plate', durationFrames: 60, content: { kind: 'null' } });
	const currentTarget = { parentElement: { getBoundingClientRect: () => ({ width: 100 }) }, setPointerCapture: (id: number) => captures.push(id) };
	try {
		await act(async () => root.render(<MotionTimelineLayerRow layer={layer} durationFrames={60} checked={false} busy={false}
			copy={motionscaperCopy('en')} onSelect={() => undefined} onMove={delta => moves.push(delta)} />));
		const bar = dom.one('button');
		const pointer = async (handler: 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture', pointerId: number, clientX: number, pointerType = 'touch', button = 0) => {
			await act(async () => { reactProps(bar)[handler]!({ button, pointerId, clientX, pointerType, currentTarget }); });
		};
		await pointer('onPointerDown', 10, 10);
		await pointer('onPointerMove', 10, 30);
		await pointer('onPointerDown', 11, 40);
		await pointer('onPointerMove', 11, 80);
		await pointer('onPointerUp', 11, 80);
		await pointer('onPointerCancel', 11, 80);
		await pointer('onLostPointerCapture', 11, 80);
		assert.deepEqual(moves, []);
		await pointer('onPointerUp', 10, 30);
		assert.deepEqual(moves, [12]);
		assert.deepEqual(captures, [10]);

		for (const handler of ['onPointerCancel', 'onLostPointerCapture'] as const) {
			await pointer('onPointerDown', 12, 10);
			await pointer('onPointerMove', 12, 80);
			await pointer(handler, 12, 80);
			await pointer('onPointerUp', 12, 80);
		}
		assert.deepEqual(moves, [12]);

		await pointer('onPointerDown', 1, 10, 'mouse', 2);
		assert.deepEqual(captures, [10, 12, 12]);
		await pointer('onPointerDown', 1, 20, 'mouse');
		await pointer('onPointerMove', 1, 30, 'mouse');
		await pointer('onPointerUp', 1, 30, 'mouse');
		let keyboardHandled = false;
		await act(async () => { reactProps(bar).onKeyDown!({ key: 'ArrowLeft', shiftKey: true, preventDefault() { keyboardHandled = true; } }); });
		assert.equal(keyboardHandled, true);
		assert.deepEqual(moves, [12, 6, -10]);
	} finally {
		await act(async () => root.unmount());
		dom.restore();
		scope.IS_REACT_ACT_ENVIRONMENT = previousAct;
		if (previousReact) Object.defineProperty(globalThis, 'React', previousReact); else Reflect.deleteProperty(globalThis, 'React');
	}
});
