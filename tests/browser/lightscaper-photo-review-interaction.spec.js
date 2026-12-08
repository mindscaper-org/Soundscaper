/* SPDX-License-Identifier: AGPL-3.0-only */

import { deflateSync } from 'node:zlib';
import { expect,test } from './helpers/browser-coverage-fixture.js';
import { pngChunk } from '../helpers/image-metadata-fixtures.ts';
import { bundledLightscaperEditorCopyForLocale } from '../../src/common/i18n/lightscaper-editor-copy.ts';
import { PHOTO_LIBRARY_DEFAULT_CATALOG_DATABASE_NAME_V2 as catalogDb } from '../../src/lightscaper/storage/photo-library-location-v2.ts';

test.beforeEach(({ browserName }) => {
	test.skip(browserName === 'webkit', 'Full WebKit original-storage workflows remain deferred.');
});

const copy=bundledLightscaperEditorCopyForLocale('en');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
function png(sample){
	const width=8,height=12,header=Buffer.alloc(13);
	header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
	const rows=Buffer.alloc(height*(width*3+1));
	for(let y=0;y<height;y++)rows.fill(sample,1+y*(width*3+1),(y+1)*(width*3+1));
	return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(rows)),pngChunk('IEND',Buffer.alloc(0))]);
}
async function open(page,{count=4,prep}={}){
	if(prep)await prep(page);
	const origin=JSON.parse(process.env.SCAPE_PLAYWRIGHT_PRODUCT_ORIGINS).lightscaper;
	await page.goto(`${origin}/en/`);
	const app=page.locator('[data-lightscaper-bound="true"]');await expect(app).toBeVisible();
	const library=app.locator('[data-photo-library]'),cards=library.locator('[data-photo-id]');
	const selected=library.locator('[data-photo-id][aria-pressed="true"]');
	const summary=label=>app.locator('summary').filter({hasText:new RegExp(`^${label}$`,'u')});
	const dialog=name=>page.getByRole('dialog',{name,exact:true});
	async function action(name,{photo=false,view=false}={}){
		const control=summary(view?copy.photoViewMenu:copy.photoFileMenu);
		if(!(await control.locator('..').evaluate(node=>node.open)))await control.press('Enter');
		if(photo){
			const submenu=summary(copy.photoPhotoMenu);
			if(!(await submenu.locator('..').evaluate(node=>node.open)))await submenu.press('Enter');
		}
		await button(app,name).press('Enter');
	}
	await action(copy.photoImportPhotos);
	const importer=dialog(copy.photoImportPhotos);
	await importer.getByLabel(copy.photoChooseFiles,{exact:true}).setInputFiles(Array.from({length:count},(_,index)=>({name:`${String(index+1).padStart(2,'0')}.png`,buffer:png(20+12*index),mimeType:'image/png'})));
	await button(importer,copy.photoImportAction).press('Enter');
	await expect(cards).toHaveCount(count);await expect(library).toHaveAttribute('aria-busy','false');
	async function review(survey=false){
		await cards.first().click();await action(copy.photoSelectAll,{photo:true});await expect(selected).toHaveCount(count);
		const view=survey?copy.photoSurveyTitle:copy.photoCompareTitle;
		await action(view,{view:true});const reviewDialog=dialog(view);await expect(reviewDialog).toBeVisible();return reviewDialog;
	}
	return {app,library,cards,selected,action,review,summary};
}
async function photos(page){
	return page.evaluate(async name=>{
		const result=req=>new Promise((resolve,reject)=>{
			req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result);
			if(req instanceof IDBOpenDBRequest)req.onupgradeneeded=()=>req.transaction.abort();
		});
		const db=await result(indexedDB.open(name));
		try{return (await result(db.transaction('photos','readonly').objectStore('photos').getAll())).map(row=>row.document);}
		finally{db.close();}
	},catalogDb);
}
async function sample(canvas){
	await expect(canvas).toHaveAttribute('width','8');await expect(canvas).toHaveAttribute('aria-busy','false');
	return canvas.evaluate(node=>Array.from(node.getContext('2d').getImageData(0,0,node.width,node.height).data));
}
async function watchPaint(page){
	await page.addInitScript(()=>{
		window.lightscaperReviewPaints=[];
		const put=CanvasRenderingContext2D.prototype.putImageData;
		CanvasRenderingContext2D.prototype.putImageData=function(image,...rest){
			const compare=this.canvas.closest('[data-compare-side]'),survey=this.canvas.closest('[data-survey-photo]');
			if(compare||survey)window.lightscaperReviewPaints.push([compare?.dataset.compareSide??survey.dataset.surveyPhoto, image.data[0],image.width*image.height]);
			return put.call(this,image,...rest);
		};
	});
}

test('Survey keyboard navigation reveals a newly focused photo',async ({page})=>{
	await page.setViewportSize({width:780,height:560});const ui=await open(page,{count:12}),dialog=await ui.review(true);
	const tiles=dialog.locator('[data-survey-photo]'), focused=dialog.locator('[data-survey-focused="true"]');
	await expect(tiles).toHaveCount(12);await expect(tiles.first()).toBeFocused();
	for(let i=1;i<12;i++){await page.keyboard.press('ArrowRight');await expect(tiles.nth(i)).toBeFocused();}
	await expect(tiles.last()).toHaveAttribute('data-survey-focused','true');
	const geometry=await focused.evaluate(node=>{
		let scroll=node.parentElement;
		while(scroll && scroll.scrollHeight<=scroll.clientHeight)scroll=scroll.parentElement;
		if(!scroll)throw new Error('No scrollport');
		const card=node.getBoundingClientRect(), zone=scroll.getBoundingClientRect();
		return {element:scroll.className,cardTop:card.top,viewportBottom:Math.min(innerHeight,zone.bottom),scrollTop:scroll.scrollTop};
	});
	expect(geometry.cardTop).toBeLessThan(geometry.viewportBottom);
});

test('Compare keeps keyboard focus after rating and advancing the candidate',async ({page})=>{
	const ui=await open(page);await ui.action(copy.photoAutoAdvance,{photo:true});
	const dialog=await ui.review();const candidate=dialog.locator('[data-compare-side="candidate"]');
	const original=await candidate.getAttribute('aria-label');const rating=candidate.locator('[data-compare-rating]');
	await rating.focus();await expect(rating).toBeFocused();await rating.selectOption('4');
	await expect(candidate).not.toHaveAttribute('aria-label',original);await expect(rating).toBeEnabled();
	await expect(candidate).toBeFocused();await page.keyboard.press('ArrowLeft');
	await expect(candidate).toHaveAttribute('aria-label',original);
	expect((await photos(page)).filter(photo=>photo.rating===4)).toHaveLength(1);
});

test('Survey restores the focused rating dropdown when it saves without advancing',async ({page})=>{
	const ui=await open(page);const dialog=await ui.review(true);
	const tile=dialog.locator('[data-survey-focused="true"]');const id=await tile.getAttribute('data-survey-photo');const rating=tile.locator('[data-survey-rating]');
	await rating.focus();await expect(rating).toBeFocused();await rating.selectOption('4');
	await expect(rating).toHaveValue('4');await expect(rating).toBeEnabled();
	await expect(rating).toBeFocused();
	await expect(tile).toHaveAttribute('data-survey-photo',id);
	expect((await photos(page)).filter(photo=>photo.rating===4)).toHaveLength(1);
});

test('Compare reuses the reference pixels when only the candidate changes',async ({page})=>{
	const ui=await open(page,{prep:watchPaint});const dialog=await ui.review();
	const reference=dialog.locator('[data-compare-side="reference"] canvas'),candidate=dialog.locator('[data-compare-side="candidate"] canvas');
	const before=await sample(reference),former=await sample(candidate);
	await page.evaluate(()=>window.lightscaperReviewPaints.length=0);await page.keyboard.press('ArrowRight');
	await expect.poll(()=>sample(candidate)).not.toEqual(former);expect(await sample(reference)).toEqual(before);
	const records=await page.evaluate(()=>window.lightscaperReviewPaints);
	expect(records.filter(([role])=>role==='reference')).toEqual([]);
});

test('Survey reuses unchanged thumbnails while moving focus between photos',async ({page})=>{
	const ui=await open(page,{prep:watchPaint});const dialog=await ui.review(true);
	const tiles=dialog.locator('[data-survey-photo]');const initial=await tiles.evaluateAll(nodes=>nodes.map(node=>node.dataset.surveyPhoto));
	const before=[];for(const canvas of await tiles.locator('canvas').all())before.push(await sample(canvas));
	await page.evaluate(()=>window.lightscaperReviewPaints.length=0);await page.keyboard.press('ArrowRight');
	await expect(tiles.nth(1)).toHaveAttribute('data-survey-focused','true');
	const after=[];for(const canvas of await tiles.locator('canvas').all())after.push(await sample(canvas));
	expect(after).toEqual(before);
	const stable=await page.evaluate(ids=>window.lightscaperReviewPaints.filter(([id])=>ids.includes(id)),initial.slice(2));
	expect(stable).toEqual([]);
});
