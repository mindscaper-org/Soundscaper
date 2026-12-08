/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect,test } from './helpers/browser-coverage-fixture.js';
import { bundledLightscaperEditorCopyForLocale } from '../../src/common/i18n/lightscaper-editor-copy.ts';

const copy=bundledLightscaperEditorCopyForLocale('en');

async function builtDesktopMenu(page){
	await page.addInitScript(()=>{
		const invoke=async()=>{throw new Error('No filesystem operation is needed to verify backend menu navigation.');};
		Object.defineProperty(window,'lightscaperDesktop',{configurable:true,value:{v1:{signalReady:async()=>undefined,onCloseRequested:()=>()=>undefined,respondToClose:async()=>undefined,photoSession:{invoke,installRetirement:()=>()=>undefined},photoRestore:{invoke}}}});
	});
	await page.goto(`${JSON.parse(process.env.SCAPE_PLAYWRIGHT_PRODUCT_ORIGINS).lightscaper}/en/`);
	const app=page.locator('[data-lightscaper-bound="true"]');await expect(app).toBeVisible();
	const menu=app.locator('[data-photo-backend-menu]');await expect(menu).toBeAttached();
	const file=app.locator('nav>details>summary').filter({hasText:new RegExp(`^${copy.photoFileMenu}$`,'u')});
	await file.press('Enter');await menu.locator('summary').press('Enter');await expect(menu).toHaveAttribute('open','');
	return {app,menu,file};
}

test('Escape leaves the native backend submenu and then the File menu',async({page})=>{
	const {menu,file}=await builtDesktopMenu(page);const web=menu.getByRole('radio',{checked:true});
	await web.focus();await expect(web).toBeFocused();await page.keyboard.press('Escape');
	await expect(menu).not.toHaveAttribute('open','');await expect(file.locator('..')).toHaveAttribute('open','');
	await expect(menu.locator('summary')).toBeFocused();await page.keyboard.press('Escape');
	await expect(file.locator('..')).not.toHaveAttribute('open','');await expect(file).toBeFocused();
});

test('Keyboard backend switch restores focus to the visible File menu',async({page})=>{
	const {menu,file}=await builtDesktopMenu(page);const web=menu.getByRole('radio',{checked:true});
	await web.focus();await page.keyboard.press('ArrowRight');
	await expect(menu.locator('[data-photo-backend-choice="native"]')).toHaveAttribute('aria-checked','true');
	await expect(file.locator('..')).not.toHaveAttribute('open','');
	await expect(file).toBeFocused();
});
