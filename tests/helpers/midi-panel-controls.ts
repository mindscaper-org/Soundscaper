/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import { act } from 'react';
import { ReactTestElement, reactProps } from './react-test-dom.ts';

export async function chooseMidiDropdown(trigger: ReactTestElement, label: string): Promise<void> {
	await act(async () => { reactProps(trigger).onClick!(); });
	const option = trigger.ownerDocument.body.querySelectorAll('[role="option"]').find(row => row.textContent === label);
	assert.ok(option, `Expected a MIDI dropdown option named ${label}`);
	await act(async () => { reactProps(option).onClick!(); });
}

export function midiNumberOwner(input: ReactTestElement): ReactTestElement {
	const wrapper = input.parentNode?.parentNode;
	assert.ok(wrapper instanceof ReactTestElement);
	return wrapper;
}

export function focusMidiNumber(input: ReactTestElement): void {
	input.focus();
	reactProps(midiNumberOwner(input)).onFocus!({ target: input });
}

export function changeMidiNumber(input: ReactTestElement, value: string): void {
	reactProps(input).onChange!({ target: { value } });
}

export function blurMidiNumber(input: ReactTestElement): void {
	reactProps(midiNumberOwner(input)).onBlur!({ target: input });
	input.ownerDocument.body.focus();
}

export async function clickMidiGrid(grid: ReactTestElement, mouseUp: () => Promise<void>, x = 4, y = 56): Promise<void> {
	await act(async () => {
		reactProps(grid).onMouseDown!({ currentTarget: grid, button: 0, clientX: x, clientY: y, preventDefault() {} });
	});
	await mouseUp();
}
