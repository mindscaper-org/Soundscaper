/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readLightscaperNativeCatalogSnapshotCurrentV1 as snapshot, readLightscaperNativeCatalogSummaryPageCurrentV1 as summary } from '../desktop/lightscaper-native-catalog-pages-current-v1.ts';
import { loadLightscaperNativeCatalogCurrentV1 as loadCatalog, loadLightscaperNativePhotoCurrentV1 as loadPhoto } from '../desktop/lightscaper-native-catalog-transactions-current-v1.ts';
import { captureLinkedGrantNamespaceCurrentV1 } from '../desktop/lightscaper-native-photo-linked-grants-binding-current-v1.ts';
import { initializeLightscaperNativePhotoLinkedGrantDatabaseCurrentV1 as initialize } from '../desktop/lightscaper-native-photo-linked-grants-database-current-v1.ts';
import { insertLinkedGrantCurrentV1 as insert, readLinkedGrantPageCurrentV1 as grants, readLinkedGrantSummaryCurrentV1 as grant, revokeLinkedGrantCurrentV1 as revoke } from '../desktop/lightscaper-native-photo-linked-grants-records-current-v1.ts';
import { readLightscaperNativePhotoLinkedInspectionPageCurrentV1 as inspection } from '../desktop/lightscaper-native-photo-linked-inspection-page-current-v1.ts';
import { LINKED_GRANT_WRITE_LOCKED_MESSAGE } from '../src/lightscaper/desktop-photo-linked-management-contract-current-v1.ts';
import { CATALOG, nativeStackQueryFixtureCurrentV1 as fixture, seedNativeStackQueryCurrentV1 as seed } from './helpers/lightscaper-native-stack-query-fixture-current.ts';

const id=(n:number):string=>n.toString(16).padStart(64,'0');
const check=():void=>{};
function grantFixture(run:(database:DatabaseSync,path:string)=>Promise<void>|void):Promise<void>{
	return fixture(async(_catalog,media)=>{
		const path=join(media,'..','grants.sqlite3'),database=new DatabaseSync(path,{timeout:10});
		try{initialize(database,await captureLinkedGrantNamespaceCurrentV1(media));await run(database,path);}
		finally{database.close();}
	});
}
function add(database:DatabaseSync,n:number):void{
	insert(database,id(n),{path:{encoding:'posix-bytes',bytes:new TextEncoder().encode(`/round9/folder-${n}`)},displayName:`Folder ${n}`},
		{volume:'1',object:String(n)},check,check);
}

test('A complete page of 64 authorized folders has a cursor only when a successor exists',async()=>{
	await grantFixture(database=>{
		for(let n=1;n<=64;n++)add(database,n);
		const first=grants(database,null);
		assert.deepEqual(first.grants.map(row=>row.grantId),Array.from({length:64},(_,i)=>id(i+1)));
		assert.equal(first.afterGrantId,null);
		add(database,65);
		const continued=grants(database,null); assert.equal(continued.afterGrantId,id(64));
		assert.deepEqual(continued.grants,first.grants);
		assert.deepEqual(grants(database,continued.afterGrantId).grants.map(row=>row.grantId),[id(65)]);
	});
});

test('A grant revoke reports a retryable opening lock before writing and succeeds after release',async()=>{
	await grantFixture((database,path)=>{
		add(database,1);
		const peer=new DatabaseSync(path,{timeout:10});
		try{
			peer.exec('BEGIN IMMEDIATE');
			assert.throws(()=>revoke(database,id(1),check,check),{message:LINKED_GRANT_WRITE_LOCKED_MESSAGE});
			assert.equal(database.isTransaction,false);
			assert.equal(grant(database,id(1))?.revoked,false);
			peer.exec('ROLLBACK');
			assert.equal(revoke(database,id(1),check,check),true);
			assert.equal(grant(database,id(1))?.revoked,true);
		}finally{if(peer.isTransaction)peer.exec('ROLLBACK');peer.close();}
	});
});

test('Checking Linked Originals validates each managed Photo once and retains the exact catalog page',async()=>{
	await fixture(async database=>{
		const seeded=seed(database,64);let reads=0;
		const signal=new AbortController().signal;
		const catalog:Parameters<typeof inspection>[0]={
			assertCurrent:()=>undefined,
			async loadCatalog(id){return loadCatalog(database,id);},
			async loadPhoto(catalogId,photoId){reads++;return loadPhoto(database,catalogId,photoId);},
			async readSummaryPage(id,options){return summary(database,id,options);},
			async readSnapshot(id,options){return snapshot(database,id,options);},
		};
		assert.equal(seeded.photos.every(photo=>photo.original.retention==='managed'),true);
		const hardware:Parameters<typeof inspection>[1]={inspect:async()=>assert.fail('Managed files do not need linked filesystem reads.')} as unknown as Parameters<typeof inspection>[1];
		const actual=await inspection(catalog,hardware,CATALOG,null,signal);
		const page=await catalog.readSummaryPage(CATALOG), root=await catalog.readSnapshot(CATALOG);
		assert.ok(root);assert.equal(page.items.length,64);
		const wanted={catalogId:CATALOG,catalogRevision:root.catalog.revision,rows:[],cursor:page.continuation===null?null:JSON.stringify({schemaVersion:1,catalogId:CATALOG,rootRevision:root.catalog.revision,indexRevision:root.indexRevision,continuation:page.continuation})};
		assert.deepEqual(actual,wanted);assert.equal(reads,64);
	});
});
