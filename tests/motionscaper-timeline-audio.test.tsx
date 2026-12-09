/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MotionAsset } from '../src/common/editor/motion-asset.ts';
import type { MotionAudioPlacement } from '../src/common/editor/motion-composition.ts';
import { motionScalar } from '../src/common/editor/motion-property.ts';
import MotionTimelineAudio from '../src/common/editor/ui/motionscaper/MotionTimelineAudio.tsx';
import { createMotionscaperProject } from '../src/motionscaper/editor-project.ts';

test('timeline audio placement labels resolve the retained library in one pass', (t) => {
	const prior = Object.getOwnPropertyDescriptor(globalThis, 'React');
	Object.defineProperty(globalThis, 'React', { configurable: true, value: React });
	t.after(() => { if (prior) Object.defineProperty(globalThis, 'React', prior); else Reflect.deleteProperty(globalThis, 'React'); });
	const base = createMotionscaperProject({ id: 'audio', title: 'Many audio placements', compositionId: 'main' });
	const zero = { num: 0, den: 1 }, one = { num: 1, den: 1 }, sha256 = 'a'.repeat(64);
	const library: MotionAsset[] = Array.from({ length: 720 }, (_, index) => ({
		kind: 'audio', id: `tone-${index}`, name: `Tone ${index}`, sha256, storageKey: `motion-sha256:${sha256}`,
		byteLength: 32, mimeType: 'audio/wav', sampleRate: 48000, channels: 1, duration: one,
	}));
	const placements: MotionAudioPlacement[] = library.map((asset, index) => ({
		id: `placement-${index}`, assetId: asset.id, startFrame: zero, inFrame: zero, outFrame: one,
		sourceStart: zero, timeScale: one, enabled: true, gain: motionScalar(1),
	}));
	const composition = { ...base.compositions[0]!, audio: placements };
	const labels: string[] = [];
	let assetReads = 0;
	const assets = new Proxy(library, { get(target, key, receiver) {
		if (typeof key === 'string' && /^\d+$/u.test(key)) assetReads++;
		return Reflect.get(target, key, receiver) as unknown;
	} });
	const view = renderToStaticMarkup(<MotionTimelineAudio copy={{}} project={{ ...base, assets, compositions: [composition] }}
		composition={composition} busy={false} onEdit={() => Promise.resolve()} />);
	for (const match of view.matchAll(/<option[^>]*>([^<]*)<\/option>/gu)) labels.push(match[1]!);
	assert.deepEqual(labels, library.map((asset, index) => `${index + 1}: ${asset.name}`));
	assert.equal(assetReads, library.length);
});
