/* SPDX-License-Identifier: AGPL-3.0-only */

import { expect, type Locator, type Page } from '@playwright/test';
import { readWavePcm } from '../../helpers/read-wave-pcm.ts';
import { closeDialog, openExportDialog, readDownloadBytes } from '../audio-editor-test-helpers.js';

type Capture = typeof globalThis & { __tracktionListening?: { streams: number[][] }; tracktionRenderRanges?: unknown };

export async function expectTracktionSurroundRack(page: Page, editor: Locator, expected: readonly Float32Array[],
	frameCount: number, frames: number[], latencyFrames = 0) {
	const dialog = await openExportDialog(page, editor);
	await dialog.getByRole('button', { name: 'Export', exact: true }).click();
	const link = dialog.locator('[data-export-download]');
	await expect(link).toHaveAttribute('href', /^blob:/u);
	const { channels } = readWavePcm(await readDownloadBytes(page, link));
	expect(channels).toHaveLength(expected.length);
	for (const [channel, pcm] of channels.entries()) {
		for (const frame of frames) expect(pcm[frame]).toBeCloseTo(expected[channel]![frame]!, 5);
	}
	await closeDialog(dialog);
	expect(await page.evaluate(() => (globalThis as Capture).tracktionRenderRanges)).toEqual([{ start: 0, end: frameCount }]);
	await editor.getByRole('button', { name: 'Play', exact: true }).click();
	await expect.poll(() => page.evaluate(() => (globalThis as Capture).__tracktionListening?.streams[0]?.length ?? 0))
		.toBeGreaterThan(Math.max(...frames) + latencyFrames);
	// The worklet captures the raw device stream, including the graph's startup latency.
	const live = await page.evaluate(({ frames, latencyFrames }) =>
		frames.map(frame => (globalThis as Capture).__tracktionListening?.streams[0]?.[frame + latencyFrames]), { frames, latencyFrames });
	for (const [index, frame] of frames.entries()) {
		const left = .5 * (expected[0]![frame]! + Math.SQRT1_2 * (expected[2]![frame]! + expected[4]![frame]!));
		expect(live[index]).toBeCloseTo(left, 5);
	}
}
