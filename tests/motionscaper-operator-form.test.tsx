/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMotionShapeOperator, createMotionTextAnimator, type MotionShapeOperator, type MotionTextAnimator } from '../src/common/editor/motion-authoring-operators.ts';
import type { MotionLayer } from '../src/common/editor/motion-composition.ts';
import { motionColor, motionScalar, motionVector } from '../src/common/editor/motion-property.ts';
import { motionRectanglePath } from '../src/common/editor/motion-shape-primitives.ts';
import MotionOperatorForm from '../src/common/editor/ui/motionscaper/MotionOperatorForm.tsx';
import { motionscaperCopy } from '../src/common/editor/ui/motionscaper/motionscaper-copy.ts';
import { createMotionscaperOperatorCommands } from '../src/motionscaper/editor-operator-commands.ts';
import { applyMotionscaperCommands } from '../src/motionscaper/editor-project-commands.ts';
import { createMotionLayer, createMotionscaperProject } from '../src/motionscaper/editor-project.ts';
import { installReactTestDom, reactProps } from './helpers/react-test-dom.ts';

const copy = motionscaperCopy('en');

test('changing Repeater Copies validates the dense shape layer only once and preserves other authored properties', async t => {
	const repeater = createMotionShapeOperator({ id: 'repeater', kind: 'repeater' });
	const opacity = { ...repeater.startOpacity, curve: { anchors: [
		{ position: { num: 0, den: 1 }, value: 1 }, { position: { num: 30, den: 1 }, value: 0.5 },
	], segments: [{ kind: 'linear' as const }] } };
	const shapes = Array.from({ length: 64 }, (_, index) => ({ id: `form-shape-${index}`,
		path: motionRectanglePath({ x: index * 4, y: 0, width: 3, height: 3 }), fill: motionColor([1, 0, 0, 1]), stroke: null,
	}));
	const layer = createMotionLayer({ id: 'shapes', name: 'Shapes', durationFrames: 300, content: {
		kind: 'shapes', shapes, operators: [{ ...repeater, startOpacity: opacity }],
	} });
	assert.equal(layer.kind, 'shapes');
	const empty = createMotionscaperProject({ id: 'operator-form', title: 'Operator form', compositionId: 'main', width: 256, height: 64 });
	const project = applyMotionscaperCommands(empty, [{ type: 'layer/add', compositionId: 'main', layer, index: 0 }]);
	const form = await mount(layer);
	try {
		let validations = 0;
		const ownKeys = Reflect.ownKeys;
		t.mock.method(Reflect, 'ownKeys', (target: object) => {
			if (Object.hasOwn(target, 'path') && Object.hasOwn(target, 'fill') && 'id' in target
				&& typeof target.id === 'string' && target.id.startsWith('form-shape-')) validations++;
			return ownKeys(target);
		});
		await form.change(copy.motionscaperOperatorField_copies!, { value: '4' });
		form.apply();
		assert.equal(validations, shapes.length);
		const edited = form.submissions.pop();
		assert.ok(edited && 'kind' in edited);
		const publish = (value: MotionShapeOperator) => applyMotionscaperCommands(project, createMotionscaperOperatorCommands({
			project, compositionId: 'main', layerId: layer.id, target: 'shape', edit: { type: 'replace', value },
		}));
		assert.equal(JSON.stringify(publish(edited)), JSON.stringify(publish({ ...repeater, copies: motionScalar(4), startOpacity: opacity })));

		await form.change(copy.motionscaperOperatorField_copies!, { value: '3.0' });
		await form.change(copy.motionscaperOperatorEnabled!, { checked: false });
		validations = 0;
		form.apply();
		assert.equal(validations, 0);
		assert.deepEqual(form.submissions.pop(), { ...layer.operators![0], enabled: false });

		await form.change(copy.motionscaperOperatorField_copies!, { value: '' });
		form.apply();
		assert.deepEqual(form.submissions, []);
		assert.match(String(form.errors[0]), /enter a finite number/iu);
	} finally { await form.dispose(); }
});

test('an animator applies newly enabled color and selector controls with an empty numeric draft', async () => {
	const animator = createMotionTextAnimator('animator');
	const layer = createMotionLayer({ id: 'text', name: 'Text', durationFrames: 300, content: { kind: 'text', document: {
		runs: [{ text: 'Motion', fontAssetId: 'font', fontSize: motionScalar(24), color: motionColor([1, 1, 1, 1]), tracking: motionScalar(0) }],
		align: 'left', lineHeight: motionScalar(1), boxSize: motionVector([128, 64]), animators: [animator],
	} } });
	assert.equal(layer.kind, 'text');
	const form = await mount(layer);
	try {
		await form.change(copy.motionscaperAnimatorColor!, { checked: true });
		await form.change(copy.motionscaperSelectorUnit!, { value: 'word' });
		form.apply();
		assert.deepEqual(form.submissions.pop(), { ...animator, color: motionColor([1, 1, 1, 1]), selector: { ...animator.selector, unit: 'word' } });
		await form.change(copy.motionscaperAnimatorColor!, { checked: false });
		form.apply();
		assert.deepEqual(form.submissions.pop(), { ...animator, selector: { ...animator.selector, unit: 'word' } });
		assert.deepEqual(form.errors, []);
	} finally { await form.dispose(); }
});

async function mount(layer: Extract<MotionLayer, { kind: 'shapes' | 'text' }>) {
	const dom = installReactTestDom();
	const root = createRoot(dom.container as unknown as Element);
	const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React');
	const scope = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const previousAct = scope.IS_REACT_ACT_ENVIRONMENT;
	scope.IS_REACT_ACT_ENVIRONMENT = true;
	Object.defineProperty(globalThis, 'React', { value: React, configurable: true });
	const submissions: (MotionShapeOperator | MotionTextAnimator)[] = [];
	const errors: unknown[] = [];
	await act(async () => { root.render(<MotionOperatorForm copy={copy} layer={layer} index={0} disabled={false}
		onError={failure => { errors.push(failure); }} onSubmit={value => { submissions.push(value); }} />); });
	return { submissions, errors,
		async change(label: string, currentTarget: { checked: boolean } | { value: string }) {
			const field = dom.container.querySelectorAll('label').find(node => node.textContent.startsWith(label))?.querySelector('input, select');
			assert.ok(field, `Missing mounted field ${label}`);
			await act(async () => { reactProps(field).onChange?.({ currentTarget }); });
		},
		apply() {
			const button = dom.container.querySelectorAll('button').find(node => node.textContent === (layer.kind === 'shapes' ? copy.motionscaperApplyOperator : copy.motionscaperApplyAnimator));
			assert.ok(button);
			reactProps(button).onClick?.();
		},
		async dispose() {
			await act(async () => { root.unmount(); });
			dom.restore();
			scope.IS_REACT_ACT_ENVIRONMENT = previousAct;
			if (previousReact) Object.defineProperty(globalThis, 'React', previousReact);
			else Reflect.deleteProperty(globalThis, 'React');
		},
	};
}
