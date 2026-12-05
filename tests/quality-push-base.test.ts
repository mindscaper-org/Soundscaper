/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';
import { selectQualityPushBase } from '../scripts/quality-push-base.ts';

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
