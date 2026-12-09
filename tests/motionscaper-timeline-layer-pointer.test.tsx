/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MotionTimelineDialog from '../src/common/editor/ui/motionscaper/MotionTimelineDialog.tsx';
import MotionTimelineLayerRow from '../src/common/editor/ui/motionscaper/MotionTimelineLayerRow.tsx';
import { motionscaperCopy } from '../src/common/editor/ui/motionscaper/motionscaper-copy.ts';
import { createMotionLayer, createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { applyMotionscaperCommands } from '../src/motionscaper/editor-project-commands.ts';
import { normalizeMotionscaperProject } from '../src/motionscaper/editor-project-validation.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

function timelineTestDom() {
	const dom = installReactTestDom();
	const root = createRoot(dom.container as unknown as Element);
	const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
	const scope = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previousAct = scope.IS_REACT_ACT_ENVIRONMENT;
	scope.IS_REACT_ACT_ENVIRONMENT = true;
	Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
	return { dom, root, async dispose() {
		await act(async () => root.unmount());
		dom.restore();
		scope.IS_REACT_ACT_ENVIRONMENT = previousAct;
		if (previousReact) Object.defineProperty(globalThis, 'React', previousReact); else Reflect.deleteProperty(globalThis, 'React');
	} };
}

test('timeline layer drag follows its owning pointer and lets Escape cancel the gesture', async () => {
	const { dom, root, dispose } = timelineTestDom();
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

		await pointer('onPointerDown', 1, 10, 'mouse');
		await pointer('onPointerMove', 1, 30, 'mouse');
		const released: number[] = [];
		let prevented = false, propagationStopped = false;
		const escape = { key: 'Escape', preventDefault() { prevented = true; }, stopPropagation() { propagationStopped = true; },
			currentTarget: { hasPointerCapture: (id: number) => id === 1, releasePointerCapture: (id: number) => released.push(id) } };
		await act(async () => { reactProps(bar).onKeyDown!(escape); });
		await pointer('onPointerUp', 1, 30, 'mouse');
		assert.deepEqual({ prevented, propagationStopped, released, moves }, { prevented: true, propagationStopped: true, released: [1], moves: [12, 6, -10] });
		prevented = false; propagationStopped = false;
		await act(async () => { reactProps(bar).onKeyDown!(escape); });
		assert.equal(prevented, false);
		assert.equal(propagationStopped, false);
	} finally { await dispose(); }
});

test('switching compositions discards a pending timeline drag even when both layers share an ID', async () => {
	const { dom, root, dispose } = timelineTestDom();
	const base = createMotionscaperProject({ id: 'timeline', title: 'First', compositionId: 'first', durationFrames: 60 });
	const composition = base.compositions[0]!;
	const layer = createMotionLayer({ id: 'shared', name: 'Plate', durationFrames: 60, content: { kind: 'null' } });
	const initial = normalizeMotionscaperProject({ ...base, compositions: [{ ...composition, layers: [layer] },
		{ ...composition, id: 'second', name: 'Second', layers: [layer] }] });
	let authored = initial;
	function Timeline() {
		const [project, setProject] = useState(initial);
		return <MotionTimelineDialog copy={motionscaperCopy('en')} project={project} busy={false} canUndo={project !== initial} canRedo={false}
			clipboard={null} onCopyLayers={() => undefined} onUndo={() => Promise.resolve()} onRedo={() => Promise.resolve()} onClose={() => undefined}
			onEdit={commands => { authored = applyMotionscaperCommands(project, commands); setProject(authored); return Promise.resolve(); }} />;
	}
	const currentTarget = { parentElement: { getBoundingClientRect: () => ({ width: 100 }) }, setPointerCapture() {} };
	const pointer = async (handler: 'onPointerDown' | 'onPointerMove' | 'onPointerUp', clientX: number) => {
		const bar = dom.one('[aria-label="Plate timing"]');
		await act(async () => { reactProps(bar)[handler]!({ button: 0, pointerId: 10, clientX, currentTarget }); });
	};
	try {
		await act(async () => root.render(<Timeline />));
		await pointer('onPointerDown', 10);
		await pointer('onPointerMove', 30);
		await act(async () => { reactProps(dom.one('[data-motion-composition]')).onChange!({ currentTarget: { value: 'second' } }); });
		await pointer('onPointerUp', 30);
		assert.deepEqual(authored.compositions.map(value => value.layers[0]!.inFrame.num), [0, 0]);
		assert.equal(authored.revision, 0);

		await pointer('onPointerDown', 10);
		await pointer('onPointerMove', 30);
		await pointer('onPointerUp', 30);
		assert.equal(authored.revision, 1);
		assert.deepEqual(authored.compositions.map(value => value.layers[0]!.inFrame.num), [0, 12]);
	} finally { await dispose(); }
});
