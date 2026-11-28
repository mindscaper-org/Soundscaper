/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import test from 'node:test';

import {
	divergentNativeMediaPlanSummaryFields,
} from '../src/common/editor/native-media-plan-envelope.ts';
import {
	divergentNativeMediaPlanEnvelopeV2Fields,
	type NativeMediaPlanEnvelopeV2,
} from '../src/common/editor/native-media-plan-envelope-v2.ts';

test('the retired native media plan envelope V3 is absent', async () => {
	const source = new URL('../src/common/editor/native-media-plan-envelope-v3.ts', import.meta.url);
	await assert.rejects(access(source), { code: 'ENOENT' });
});

function envelope(summary: unknown): NativeMediaPlanEnvelopeV2 {
	return {
		envelopeVersion: 2,
		planVersion: 14,
		strategy: 'framescaper-unified-exact-v14-native',
		fingerprint: 'a'.repeat(64),
		canonicalByteLength: 128,
		summary,
		plan: { version: 14 },
	} as unknown as NativeMediaPlanEnvelopeV2;
}

/** Summaries the canonical form refuses, and which describe different plans. */
const INDESCRIBABLE = Object.freeze([
	{ width: 1_920, height: Number.NaN },
	{ width: 1_280, height: Number.POSITIVE_INFINITY },
]);

test('V2 reports summaries no canonical form can describe as divergent', () => {
	const [left, right] = INDESCRIBABLE;
	assert.deepEqual(
		divergentNativeMediaPlanEnvelopeV2Fields(envelope(left), envelope(right)),
		['summary'],
	);
});

test('V1 already refuses to let two indescribable summaries agree', () => {
	const [left, right] = INDESCRIBABLE;
	assert.deepEqual(
		divergentNativeMediaPlanSummaryFields(left, right as never),
		['height', 'width'],
	);
});

test('describable summaries still compare on their content alone', () => {
	const summary = { width: 1_920, height: 1_080 };
	assert.deepEqual(divergentNativeMediaPlanEnvelopeV2Fields(envelope(summary), envelope({ ...summary })), []);
	assert.deepEqual(divergentNativeMediaPlanEnvelopeV2Fields(envelope(summary), envelope({ ...summary, height: 720 })),
		['summary']);
});
