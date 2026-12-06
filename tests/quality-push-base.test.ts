/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { selectQualityPushBase, selectQualityScopeBases, verifiedQualityProducts, verifiedQualityRun } from '../scripts/quality-push-base.ts';

const old = '1'.repeat(40), before = '2'.repeat(40), head = '3'.repeat(40), unrelated = '4'.repeat(40);
const ancestor = (base: string, tip: string): boolean => [old, before].includes(base) && [before, head].includes(tip);

test('a push includes earlier unverified pushes and every commit in the current push', () => {
	assert.equal(selectQualityPushBase(before, head, [unrelated, old], ancestor), old);
	assert.equal(selectQualityPushBase(before, head, [before, old], ancestor), before);
});

test('missing history, zero SHAs, malformed results and rewritten history require full Quality', () => {
	assert.equal(selectQualityPushBase(before, head, [], ancestor), null);
	assert.equal(selectQualityPushBase(before, head, ['main', head, unrelated], ancestor), null);
	assert.equal(selectQualityPushBase('0'.repeat(40), head, [old], ancestor), null);
	assert.equal(selectQualityPushBase(before, head, [old], () => false), null);
});

test('successful product coverage advances only its own base even on a failed workflow run', () => {
	const selected = selectQualityScopeBases(before, head, [
		{ sha: unrelated, full: true, products: [] },
		{ sha: before, full: false, products: ['lightscaper'] },
		{ sha: old, full: true, products: [] },
	], ancestor);
	assert.deepEqual(selected, { repository: old, soundscaper: old, framescaper: old, lightscaper: before, motionscaper: old });
});

test('unverified products have no baseline when no complete branch run passed', () => {
	assert.deepEqual(selectQualityScopeBases(before, head, [{ sha: before, full: false, products: ['motionscaper'] }], ancestor),
		{ repository: null, soundscaper: null, framescaper: null, lightscaper: null, motionscaper: before });
});

test('a failed production deploy leaves its previous verified revision in use', () => {
	const jobs = [
		{ name: 'soundscaper / Coverage', conclusion: 'success' },
		{ name: 'framescaper / Coverage', conclusion: 'success' },
		{ name: 'motionscaper / Coverage', conclusion: 'success' },
		{ name: 'lightscaper / Coverage', conclusion: 'failure' },
		{ name: 'Deploy soundscaper / Publish', conclusion: 'failure' },
		{ name: 'Deploy framescaper / Publish', conclusion: 'success' },
	];
	assert.deepEqual(verifiedQualityProducts(jobs, false), ['soundscaper', 'framescaper', 'motionscaper']);
	assert.deepEqual(verifiedQualityProducts(jobs, true), ['framescaper', 'motionscaper']);
});

test('a green bootstrap provides product evidence only', () => {
	const jobs = [{ name: 'Product coverage (bootstrap)', conclusion: 'success' }, { name: 'lightscaper / Coverage', conclusion: 'success' }];
	assert.deepEqual(verifiedQualityRun(before, jobs, true, false), { sha: before, full: false, products: ['lightscaper'] });
	assert.deepEqual(verifiedQualityRun(before, [{ name: 'Coverage', conclusion: 'success' }], true, false),
		{ sha: before, full: true, products: [] });
});
