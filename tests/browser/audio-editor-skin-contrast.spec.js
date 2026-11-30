import { capturePassingScreenshot } from './helpers/passing-screenshots.js';
import { expect, monoTone, test } from './audio-editor-test-fixtures.js';
import { bootEditor, chooseCommandAction, chooseNestedCommandAction, clipByName, importFiles, registerAudioEditorHooks } from './audio-editor-test-helpers.js';

async function appearance(page, editor) {
	await chooseCommandAction(page, editor, 'Edit', 'Preferences');
	const dialog = page.getByRole('dialog', { name: 'Editor preferences', exact: true });
	await dialog.getByRole('tab', { name: /Appearance$/u }).click();
	return dialog;
}

// Composite transparent ancestors, so a token-only test cannot miss a control
// that is actually mounted over a different panel. Ignore disabled controls:
// they are exempt from the interactive contrast requirement.
async function contrast(locator, property = 'color', minimum = 4.5, outside = false) {
	await expect(locator.first()).toBeVisible();
	for (const element of await locator.all()) {
		if (!await element.isVisible() || !await element.isEnabled()) continue;
		const result = await element.evaluate(async (node, { property, outside }) => {
			getComputedStyle(node).backgroundColor;
			await Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
			const rgb = (value) => {
				const values = value.match(/[\d.]+/gu).map(Number);
				if (value.startsWith('color(srgb ')) return values.map((v, i) => i < 3 ? v * 255 : v);
				if (!value.startsWith('rgb')) throw new Error(`Unsupported contrast color: ${value}`);
				return values;
			};
			const composite = (front, back) => front.slice(0, 3).map((v, i) => v * (front[3] ?? 1) + back[i] * (1 - (front[3] ?? 1)));
			const background = (target) => {
				if (!target) return [255, 255, 255];
				return composite(rgb(getComputedStyle(target).backgroundColor), background(target.parentElement));
			};
			const luminance = (color) => color.map((v) => {
				v /= 255;
				return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			}).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
			const back = background(outside ? node.parentElement : node);
			const front = composite(rgb(getComputedStyle(node)[property]), back);
			const a = luminance(front);
			const b = luminance(back);
			return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), text: node.textContent, front, back };
		}, { property, outside });
		expect(result.ratio, JSON.stringify(result)).toBeGreaterThanOrEqual(minimum);
	}
}

test('default light theme keeps vertical ruler numbers readable', async ({ page }) => {
	registerAudioEditorHooks();
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [monoTone]);
	const dialog = await appearance(page, editor);
	await dialog.getByRole('radio', { name: 'Light', exact: true }).click();
	await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await expect(editor).toHaveAttribute('data-editor-skin', 'default');
	await contrast(editor.locator('.audio-editor-vertical-ruler .vertical-ruler__label'));
});

test('dark theme keeps the clip menu glyph readable over its light clip header', async ({ page }) => {
	registerAudioEditorHooks();
	const editor = await bootEditor(page, '/embed/en/');
	await importFiles(editor, [monoTone]);
	const preferences = await appearance(page, editor);
	await preferences.getByRole('radio', { name: 'Dark', exact: true }).check();
	await preferences.getByRole('button', { name: 'Close', exact: true }).last().click();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	const clip = clipByName(editor, monoTone.name);
	const menu = clip.getByRole('button', { name: 'Clip menu', exact: true });
	await contrast(menu, 'color', 3);
	await menu.hover();
	await contrast(menu, 'color', 3);
	await clip.focus();
	await clip.press('Enter');
	await contrast(menu, 'color', 3);
});

for (const product of ['soundscaper', 'framescaper']) {
	test.describe(`${product} skin contrast`, () => {
		registerAudioEditorHooks();
		const path = product === 'soundscaper' ? '/embed/en/' : '/framescaper/embed/en/';
		for (const mode of ['Light', 'Dark']) {
			test(`high-contrast/${mode} keeps track headings, labels, rulers and meters readable`, async ({ page }, testInfo) => {
				const editor = await bootEditor(page, path);
				await importFiles(editor, [monoTone]);
				await chooseCommandAction(page, editor, 'Edit', 'Add label');
				await page.keyboard.press('Escape');
				const dialog = await appearance(page, editor);
				await dialog.getByRole('radio', { name: mode, exact: true }).click();
				await dialog.getByRole('button', { name: 'High-contrast theme', exact: true }).click();
				await expect(editor).toHaveAttribute('data-editor-skin', 'high-contrast');
				await expect(page.locator('html')).toHaveAttribute('data-theme', mode.toLowerCase());
				await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
				await contrast(editor.locator('.audio-editor-ruler-corner'));
				await contrast(editor.locator('.audio-editor-label-track-title [data-track-name]'));
				// Framescaper exposes playback metering; Soundscaper also has recording metering.
				const meters = product === 'soundscaper' ? ['playback-meter', 'recording-meter'] : ['playback-meter'];
				for (const panel of meters) {
					await contrast(editor.locator(`[data-workspace-panel="${panel}"] .kw-audio-editor__playback-meter-ruler span`));
				}
				await contrast(editor.locator('.audio-editor-vertical-ruler .vertical-ruler__label'));
				await contrast(editor.locator('.vertical-ruler__tick-mark'), 'backgroundColor', 3, true);
				await capturePassingScreenshot(page, { path: testInfo.outputPath(`High-contrast-${mode}.png`) });
			});
		}
		for (const skin of ['sakura', 'lilac', 'techno', 'retro']) {
			for (const mode of ['Light', 'Dark']) {
				test(`${skin}/${mode} scale, dialogs, buttons, checkboxes and portals`, async ({ page }) => {
					test.setTimeout(60_000);
					const editor = await bootEditor(page, `${path}?useskin=${skin}`);
					// Apply after navigation, which can reset Firefox's media emulation.
					await page.emulateMedia({ colorScheme: mode.toLowerCase() });
					await importFiles(editor, [monoTone]);
					const dialog = await appearance(page, editor);
					await dialog.getByRole('radio', { name: mode, exact: true }).click();
					await contrast(dialog.locator('.editor-skin-choice, .labeled-checkbox__label'));
					const checkbox = dialog.getByRole('checkbox', { name: 'Follow system theme', exact: true });
					await expect(checkbox).toBeVisible();
					await expect(checkbox).toHaveCSS('border-width', '0px');
					await checkbox.hover();
					await expect(checkbox).toHaveCSS('border-width', '0px');
					// Space tests the real checkbox keyboard path.
					await page.keyboard.press('Tab');
					await checkbox.focus();
					await page.keyboard.press('Space');
					await expect(checkbox).toHaveAttribute('aria-checked', 'true');
					await expect(checkbox).toHaveCSS('border-width', '0px');
					await expect(checkbox).not.toHaveCSS('box-shadow', 'none');
					await contrast(dialog.locator('.checkbox__icon'), 'color', 3);
					await page.mouse.down();
					await contrast(dialog.locator('.checkbox__icon'), 'color', 3);
					await page.mouse.move(0, 0);
					await page.mouse.up();
					await page.keyboard.press('Space');
					const button = dialog.getByRole('button', { name: 'Close', exact: true }).last();
					await contrast(dialog.locator('.button:not(:disabled)'));
					await button.hover();
					await contrast(button);
					await page.mouse.down();
					await contrast(button);
					await page.mouse.move(0, 0);
					await page.mouse.up();
					await dialog.getByRole('tab', { name: /Track display$/u }).click();
					await dialog.getByRole('group', { name: 'Default view', exact: true }).getByRole('button').click();
					await contrast(page.getByRole('listbox', { name: /^Default view(?::|$)/u }).getByRole('option'));
					await page.keyboard.press('Escape');
					await button.click();
					const labels = editor.locator('.audio-editor-vertical-ruler .vertical-ruler__label');
					await expect(labels.first()).toBeVisible();
					await expect(page.locator('html')).toHaveAttribute('data-theme', mode.toLowerCase());
					await contrast(labels);
					const rulerBackground = await editor.locator('.audio-editor-vertical-ruler').first()
						.evaluate((node) => getComputedStyle(node).backgroundColor);
					// The rightmost gradient continues the ruler through empty timeline space.
					await expect(editor.locator('.audio-editor-timeline-scroll'))
						.toHaveCSS('background-image', new RegExp(`${RegExp.escape(rulerBackground)} 1px\\)`));
					await contrast(editor.locator('.vertical-ruler__tick-mark'), 'backgroundColor', 3, true);
					if (product === 'soundscaper') {
						await chooseNestedCommandAction(page, editor, 'View', ['Workspace', 'Audacity']);
						await contrast(editor.locator('.kw-audio-editor__snap-control .labeled-checkbox__label'));
						await expect(editor.locator('.kw-audio-editor__snap-control .checkbox')).toHaveCSS('border-width', '0px');
						if (skin === 'retro') {
							await expect(editor.getByRole('button', { name: /^Snap interval:/u }))
								.toHaveCSS('background-color', mode === 'Light' ? 'rgb(192, 192, 192)' : 'rgb(60, 64, 67)');
						}
						await chooseCommandAction(page, editor, 'Generate', 'Tone');
						const generator = page.getByRole('dialog', { name: 'Tone', exact: true });
						await expect(generator).toBeVisible();
						await contrast(generator.getByRole('textbox'));
						for (const variant of ['primary', 'secondary']) {
							const action = generator.locator(`.button--${variant}`).first();
							await contrast(action);
							await action.hover();
							await contrast(action);
							await page.mouse.down();
							await contrast(action);
							await page.mouse.move(0, 0);
							await page.mouse.up();
						}
					}
				});
			}
		}

		test('Retro paints gray clip bodies and gives preference choices a recessed face', async ({ page }) => {
			const editor = await bootEditor(page, `${path}?useskin=retro`);
			await importFiles(editor, [monoTone]);
			await chooseCommandAction(page, editor, 'Select', 'Select none');
			const dialog = await appearance(page, editor);
			const light = dialog.getByRole('radio', { name: 'Light', exact: true });
			await light.click();
			const recess = /^rgb\(37, 37, 37\) 1px 1px/u;
			await expect(light).toHaveCSS('appearance', 'none');
			await expect(light).toHaveCSS('box-shadow', recess);
			await expect(light).toBeChecked();
			const radioBounds = await light.boundingBox();
			expect(radioBounds.height).toBe(radioBounds.width);
			const checkbox = dialog.getByRole('checkbox', { name: 'Follow system theme', exact: true });
			await expect(checkbox).toHaveCSS('border-radius', '0px');
			await expect(checkbox).toHaveCSS('box-shadow', recess);
			await checkbox.press('Space');
			await expect(checkbox).toBeChecked();
			await expect(light).not.toBeChecked();
			expect(await light.evaluate((node) => getComputedStyle(node, '::before').content)).toBe('none');
			await light.click();
			for (const name of ['Keep this skin', 'End preview', 'Layout: Automatic']) {
				await expect(dialog.getByRole('button', { name, exact: true })).toHaveCSS('background-color', 'rgb(192, 192, 192)');
			}
			const canvas = editor.locator('.audio-editor-timeline-scroll');
			const clip = clipByName(editor, monoTone.name);
			const body = clip.locator('.clip-body');
			for (const mode of ['Light', 'Dark']) {
				await dialog.getByRole('radio', { name: mode, exact: true }).click();
				await expect(canvas).toHaveCSS('background-color', 'rgb(160, 160, 160)');
				await expect(body).toHaveCSS('background-color', 'rgb(192, 192, 192)');
			}
			if (product === 'soundscaper') {
				await light.click();
				await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
				await clip.locator('xpath=ancestor::div[@data-track-row]').getByRole('button', { name: 'Track menu', exact: true }).click();
				await page.getByRole('menuitem', { name: 'Track color', exact: true }).click();
				const red = page.getByRole('menuitem', { name: 'Track color: Red', exact: true });
				await expect(red).toBeVisible();
				const redColor = await red.evaluate((node) => getComputedStyle(node).backgroundColor);
				await expect(page.getByRole('menuitem', { name: 'Track color: Green', exact: true })).not.toHaveCSS('background-color', redColor);
				await red.click();
				await expect(body).toHaveAttribute('data-color', 'red');
				await expect(body).toHaveCSS('background-color', 'rgb(192, 192, 192)');
				await chooseCommandAction(page, editor, 'Generate', 'Chirp');
				const chirp = page.getByRole('dialog', { name: 'Chirp', exact: true });
				const linear = chirp.getByRole('radio', { name: 'Linear', exact: true });
				await expect(linear.locator('.radio__indicator')).toHaveCSS('box-shadow', recess);
				await linear.press('Space');
				await expect(linear).toHaveAttribute('aria-checked', 'true');
			}
		});

		test('Retro buttons have raised and pressed edges with stable bounds', async ({ page }) => {
			const editor = await bootEditor(page, `${path}?useskin=retro`);
			const dialog = await appearance(page, editor);
			await dialog.getByRole('radio', { name: 'Light', exact: true }).click();
			await expect(dialog.getByRole('status')).toContainText('Previewing Retro');
			const button = dialog.getByRole('button', { name: 'Close', exact: true }).last();
			const label = button.getByText('Close', { exact: true });
			const raised = /rgb\(255, 255, 255\) 1px 1px/u;
			await expect(button).toHaveCSS('border-radius', '0px');
			await expect(button).toHaveCSS('box-shadow', raised);
			const bounds = await button.boundingBox();
			const idle = await label.boundingBox();
			await button.hover();
			await page.mouse.down();
			await expect(button).toHaveCSS('box-shadow', /^rgb\(37, 37, 37\) 1px 1px/u);
			expect(await button.boundingBox()).toEqual(bounds);
			expect((await label.boundingBox()).y - idle.y).toBeCloseTo(1);
			await page.mouse.move(0, 0);
			await page.mouse.up();
			await page.keyboard.press('Tab');
			await button.focus();
			await expect(button).toHaveCSS('outline-style', 'dotted');
			await page.keyboard.press('Space');
			await expect(dialog).toBeHidden();
			await expect(editor.getByRole('button', { name: 'Play', exact: true })).toHaveCSS('box-shadow', raised);
			await contrast(editor.getByRole('button', { name: 'New project', exact: true }));
		});

		for (const mode of ['Light', 'Dark']) test(`Sakura/${mode} buttons have deep travel, stable bounds and keyboard focus`, async ({ page }, testInfo) => {
			const editor = await bootEditor(page, `${path}?useskin=sakura`);
			const dialog = await appearance(page, editor);
			await dialog.getByRole('radio', { name: mode, exact: true }).click();
			const button = dialog.getByRole('button', { name: 'Close', exact: true }).last();
			const label = button.locator('.button__text');
			const bounds = await button.boundingBox();
			const idle = await label.boundingBox();
			await page.keyboard.press('Tab');
			await button.focus();
			await expect(button).toHaveCSS('outline-style', 'solid');
			await contrast(button, 'outlineColor', 3, true);
			await capturePassingScreenshot(page, { path: testInfo.outputPath('Sakura-raised.png') });
			// Native Firefox buttons activate on Space release without :active.
			// Check face travel with the pointer, then keyboard activation below.
			await button.hover();
			await page.mouse.down();
			await expect.poll(async () => (await label.boundingBox()).y - idle.y).toBeGreaterThanOrEqual(5);
			expect(await button.boundingBox()).toEqual(bounds);
			await contrast(button);
			await capturePassingScreenshot(page, { path: testInfo.outputPath('Sakura-pressed.png') });
			await page.mouse.move(0, 0);
			await page.mouse.up();
			await expect(dialog).toBeVisible();
			await button.focus();
			await page.keyboard.press('Space');
			await expect(dialog).toBeHidden();
			await appearance(page, editor);
			await page.emulateMedia({ reducedMotion: 'reduce' });
			expect(await label.evaluate((node) => Number.parseFloat(getComputedStyle(node).transitionDuration))).toBeLessThanOrEqual(0.001);
			await dialog.getByRole('button', { name: 'High-contrast theme', exact: true }).click();
			await expect(label).toHaveCSS('transform', 'none');
			await dialog.getByRole('button', { name: 'Sakura', exact: true }).click();
			await expect(label).not.toHaveCSS('transform', 'none');
		});
	});
}
