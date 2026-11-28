/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

import type { TracktionClipCommand } from '../src/soundscaper/tracktion-project-contract.ts';
import { TracktionClipEditDialog } from '../src/soundscaper/ui/TracktionClipEditDialog.tsx';
import { renderTracktionClipOptions, TracktionClipRows } from '../src/soundscaper/ui/tracktion-clip-display.tsx';

async function mountEditor(context: TestContext, embedded = false) {
	const { window: host } = new JSDOM('<main></main><iframe></iframe>');
	const window = embedded ? host.document.querySelector('iframe')?.contentWindow as (Window & typeof globalThis) | null : host;
	assert.ok(window);
	const closedInDocument: boolean[] = [];
	Object.defineProperties(window.HTMLDialogElement.prototype, {
		showModal: { value(this: HTMLDialogElement) { this.open = true; } },
		close: { value(this: HTMLDialogElement) { closedInDocument.push(this.isConnected); this.open = false; } },
	});
	const { document } = window;
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, window, document, Element: window.Element,
		HTMLInputElement: window.HTMLInputElement, FormData: window.FormData, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, value });
	}
	const { createRoot } = await import('react-dom/client');
	const root = createRoot(document.body);
	context.after(async () => {
		await act(async () => root.unmount());
		host.close();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	});
	return { window, document, root, closedInDocument };
}

void test('Tracktion reuses read-only clip list nodes when the selected track changes', async (context) => {
	const { document, root } = await mountEditor(context);
	const clips = (names: readonly string[]) => names.map((name, index) => ({ id: name, name,
		start: index * 64, end: index * 64 + 64, sourceOffset: 0 }));
	await act(async () => root.render(<ul><TracktionClipRows trackId="one" clips={clips(['Speech', 'Music', 'Fade'])} /></ul>));
	const original = [...document.querySelectorAll('li')];
	await act(async () => root.render(<ul><TracktionClipRows trackId="two" clips={clips(['Wind', 'Street', 'Room'])} /></ul>));
	const switched = [...document.querySelectorAll('li')];
	assert.deepEqual(switched.map((row) => row.textContent), ['Wind (0–64)', 'Street (64–128)', 'Room (128–192)']);
	assert.ok(switched.every((row, index) => row === original[index]), 'same-size tracks reuse their existing list nodes');

	await act(async () => root.render(<ul><TracktionClipRows trackId="two" clips={clips(['Room', 'Wind'])} /></ul>));
	const shorter = [...document.querySelectorAll('li')];
	assert.deepEqual(shorter.map((row) => row.textContent), ['Room (0–64)', 'Wind (64–128)']);
	assert.ok(shorter[0] === original[2] && shorter[1] === original[0], 'reordered clips keep their own list nodes');
	assert.equal(original[1]?.isConnected, false);
});

void test('Tracktion keeps frame spans left to right without changing clip names or disambiguators', async (context) => {
	const { document, root } = await mountEditor(context);
	document.documentElement.dir = 'rtl';
	const originalName = 'المطر (256–512)';
	const clips = ['a', 'b'].map((id) => ({ id, name: originalName, start: 256, end: 512, sourceOffset: 0 }));
	await act(async () => root.render(<>
		<ul><TracktionClipRows trackId="one" clips={clips} /></ul>
		<select>{renderTracktionClipOptions(clips)}</select>
	</>));
	const rows = [...document.querySelectorAll('li')];
	const labels = [`${originalName} (256–512) (Clip 1)`, `${originalName} (256–512) (Clip 2)`];
	assert.deepEqual(rows.map((row) => row.textContent), labels);
	for (const row of rows) {
		assert.equal(row.querySelector('bdi[dir="ltr"]')?.textContent, '(256–512)');
		assert.equal(row.firstChild?.textContent, `${originalName} `);
	}
	const options = [...document.querySelectorAll('option')];
	assert.deepEqual(options.map((option) => option.value), ['a', 'b']);
	assert.deepEqual(options.map((option) => option.textContent), labels);
	assert.deepEqual(options.map((option) => option.getAttribute('aria-label')), labels);
	assert.deepEqual(options.map((option) => option.label), [
		`${originalName} \u2066(256–512)\u2069 (Clip 1)`, `${originalName} \u2066(256–512)\u2069 (Clip 2)`,
	]);
});

void test('taking the Tracktion clip dialog off screen closes its native modal while still mounted', async (context) => {
	const { document, root, closedInDocument } = await mountEditor(context);
	const clips = [{ id: 'clip', name: 'Take', start: 0, end: 128, sourceOffset: 0 }];
	const tracks = [{ id: 'track', name: 'Voice', clipCount: 1 }];
	await act(async () => root.render(<TracktionClipEditDialog kind="trim" clips={clips}
		tracks={tracks} sourceTrackId="track" busy={false} failure="" onApply={() => undefined} onDismiss={() => root.render(null)} />));
	const dialog = document.querySelector('dialog[open]');
	const cancel = dialog?.querySelector<HTMLButtonElement>('button[type="button"]');
	assert.ok(cancel);
	await act(async () => { cancel.click(); });
	assert.equal(document.querySelector('dialog'), null);
	assert.deepEqual(closedInDocument, [true]);
});

void test('Tracktion clip dialogs share unchanged options and refresh a newly acknowledged clip row', async (context) => {
	const { document, root } = await mountEditor(context);
	let labelsRead = 0;
	let optionBuilds = 0;
	const source = Array.from({ length: 768 }, (_, index) => ({ id: String(index), start: index * 64, end: index * 64 + 64,
		sourceOffset: 0, get name() { labelsRead += 1; return `Clip ${index}`; } }));
	const clips = new Proxy(source, {
		get(rows, property, receiver) {
			if (property === 'map') optionBuilds += 1;
			return Reflect.get(rows, property, receiver);
		},
	});
	const tracks = [{ id: 'track', name: 'Voice', clipCount: clips.length }];
	const open = async (kind: 'trim' | 'duplicateClip', rows = clips) => {
		await act(async () => root.render(<TracktionClipEditDialog kind={kind} clips={rows}
			tracks={tracks} sourceTrackId="track" busy={false} failure="" onApply={() => undefined} onDismiss={() => root.render(null)} />));
		const select = document.querySelector<HTMLSelectElement>('dialog select');
		assert.ok(select);
		assert.equal(select.options.length, clips.length);
		return select;
	};
	const close = async () => {
		const cancel = document.querySelector<HTMLButtonElement>('dialog button[type="button"]');
		assert.ok(cancel);
		await act(async () => { cancel.click(); });
	};
	assert.equal((await open('trim')).options[767]?.textContent, 'Clip 767 (49088–49152)');
	assert.equal(labelsRead, 768);
	await close();
	assert.equal((await open('duplicateClip')).options[767]?.textContent, 'Clip 767 (49088–49152)');
	assert.equal(labelsRead, 768);
	assert.equal(optionBuilds, 1);
	await close();

	const changed = clips.slice();
	changed[767] = { id: '767', start: 49_088, end: 49_120, sourceOffset: 0,
		get name() { labelsRead += 1; return 'Edited clip'; } };
	assert.equal((await open('trim', changed)).options[767]?.textContent, 'Edited clip (49088–49120)');
	assert.equal(labelsRead, 769);
});

void test('overlapping Tracktion clips have distinct choices that select the original clip IDs', async (context) => {
	const { window, document, root } = await mountEditor(context);
	const clips = [{ id: 'a', name: 'Same  take', start: 0, end: 128, sourceOffset: 0 },
		{ id: 'b', name: 'Same take', start: 0, end: 128, sourceOffset: 256 },
		{ id: 'c', name: 'Same take', start: 128, end: 256, sourceOffset: 0 }];
	const tracks = [{ id: 'track', name: 'Voice', clipCount: clips.length }];
	const edits: TracktionClipCommand[] = [];
	const onApply = (edit: TracktionClipCommand) => { edits.push(edit); };
	for (const kind of ['trim', 'moveClip', 'duplicateClip'] as const) {
		await act(async () => root.render(<TracktionClipEditDialog key={kind} kind={kind} clips={clips} tracks={tracks}
			sourceTrackId="track" busy={false} failure="" onApply={onApply} onDismiss={() => undefined} />));
		const picker = document.querySelector<HTMLSelectElement>('dialog select');
		const form = document.querySelector('dialog form');
		assert.ok(picker && form);
		assert.deepEqual(Array.from(picker.options, (option) => option.textContent), [
			'Same take (0–128) (Clip 1)', 'Same take (0–128) (Clip 2)', 'Same take (128–256)',
		]);
		await act(async () => {
			picker.value = 'b';
			picker.dispatchEvent(new window.Event('change', { bubbles: true }));
		});
		await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
	}
	assert.deepEqual(edits, [{ kind: 'trim', clipId: 'b', start: 0, end: 128 },
		{ kind: 'moveClip', clipId: 'b', trackId: 'track', start: 0 },
		{ kind: 'duplicateClip', clipId: 'b', trackId: 'track', start: 128 }]);
	await act(async () => root.render(<TracktionClipEditDialog kind="trim" clips={clips.slice(1)} tracks={tracks}
		sourceTrackId="track" busy={false} failure="" onApply={onApply} onDismiss={() => undefined} />));
	assert.equal(document.querySelector<HTMLSelectElement>('dialog select')?.options[0]?.textContent, 'Same take (0–128)');
});

for (const kind of ['moveClip', 'duplicateClip'] as const) void test(`the ${kind} dialog keeps the destination when changing clips and retrying`, async (context) => {
	const { window, document, root } = await mountEditor(context);
	let clipLabelsRead = 0;
	let trackLabelsRead = 0;
	const clips = Array.from({ length: 768 }, (_, index) => ({ id: String(index), start: index * 128, end: index * 128 + 64,
		sourceOffset: 0, get name() { clipLabelsRead += 1; return `Clip ${index}`; } }));
	const tracks = [{ id: 'source', clipCount: clips.length, get name() { trackLabelsRead += 1; return 'Source'; } },
		{ id: 'destination', clipCount: 0, get name() { trackLabelsRead += 1; return 'Destination'; } }];
	const commands: TracktionClipCommand[] = [];
	const onApply = (command: TracktionClipCommand) => { commands.push(command); };
	const onDismiss = () => assert.fail('The dialog should remain open');
	const render = (busy: boolean, failure = '') => act(async () => root.render(<TracktionClipEditDialog kind={kind}
		clips={clips} tracks={tracks} sourceTrackId="source" busy={busy} failure={failure} onApply={onApply} onDismiss={onDismiss} />));
	await render(false);
	assert.equal(clipLabelsRead, 768);
	assert.equal(trackLabelsRead, 2);
	const picker = document.querySelector<HTMLSelectElement>('select');
	const initialDestination = document.querySelector<HTMLSelectElement>('select[name="track"]');
	assert.ok(picker && initialDestination);
	assert.equal(picker.options.length, 768);
	assert.equal(initialDestination.value, 'source');
	initialDestination.value = 'destination';
	await act(async () => {
		picker.value = '767';
		picker.dispatchEvent(new window.Event('change', { bubbles: true }));
	});
	const start = document.querySelector<HTMLInputElement>('input[name="start"]');
	const destination = document.querySelector<HTMLSelectElement>('select[name="track"]');
	const form = document.querySelector('form');
	const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
	assert.ok(start && destination && form && submit);
	assert.equal(destination.value, 'destination');
	assert.equal(start.value, String(kind === 'duplicateClip' ? clips[767].end : clips[767].start));
	start.value = '100000';
	const command = { kind, clipId: '767', trackId: 'destination', start: 100000 };
	const submitForm = async () => {
		await act(async () => { form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
	};
	start.focus();
	await submitForm();
	assert.deepEqual(commands, [command]);
	await render(true);
	assert.equal(start.disabled, true);
	assert.equal(submit.disabled, true);
	start.blur();
	assert.equal(document.activeElement, document.body);
	await submitForm();
	assert.deepEqual(commands, [command]);
	await render(false, 'Retry the move');
	assert.equal(start.disabled, false);
	assert.equal(document.activeElement, start);
	assert.equal(submit.disabled, false);
	assert.equal(picker.value, '767');
	assert.equal(start.value, '100000');
	assert.equal(destination.value, 'destination');
	assert.equal(picker.options[767]?.textContent, 'Clip 767 (98176–98240)');
	assert.equal(document.querySelector('[role="alert"]')?.textContent, 'Retry the move');
	await submitForm();
	assert.deepEqual(commands, [command, command]);
	assert.equal(clipLabelsRead, 768);
	assert.equal(trackLabelsRead, 2);
});

void test('a sandboxed clip dialog applies by button and Enter without native form submission', async (context) => {
	const { window, document, root } = await mountEditor(context, true);
	const clips = [{ id: 'clip', name: 'Voice', start: 0, end: 1024, sourceOffset: 0 }];
	const tracks = [{ id: 'track', name: 'Talk', clipCount: 1 }];
	const commands: TracktionClipCommand[] = [];
	const onApply = (command: TracktionClipCommand) => { commands.push(command); };
	const render = (busy: boolean) => act(async () => root.render(<TracktionClipEditDialog kind="trim" clips={clips}
		tracks={tracks} sourceTrackId="track" busy={busy} failure="" onApply={onApply} onDismiss={() => undefined} />));
	await render(false);
	const form = document.querySelector('form');
	const target = form?.querySelector('button[type="submit"]');
	const start = form?.querySelector<HTMLInputElement>('input[name="start"]');
	assert.ok(form && target instanceof window.HTMLButtonElement && start);
	let nativeSubmissions = 0;
	form.addEventListener('submit', (event) => {
		nativeSubmissions += 1;
		event.preventDefault();
		event.stopPropagation();
	});
	start.value = '1024';
	await act(async () => { target.click(); });
	assert.deepEqual(commands, []);
	start.value = '64';
	const pressEnter = (isComposing: boolean) => start.dispatchEvent(new window.KeyboardEvent('keydown', {
		key: 'Enter', bubbles: true, cancelable: true, isComposing,
	}));
	await act(async () => { pressEnter(true); });
	assert.deepEqual(commands, []);
	await act(async () => { target.click(); pressEnter(false); });
	await render(true);
	await act(async () => { target.click(); pressEnter(false); });
	const expected = { kind: 'trim', clipId: 'clip', start: 64, end: 1024 };
	assert.deepEqual(commands, [expected, expected]);
	assert.equal(nativeSubmissions, 0);
});
