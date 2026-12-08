/* SPDX-License-Identifier: AGPL-3.0-only */

import type {
	DisposableVideoMotionWebGl2AcceleratorV1,
	VideoMotionWebGl2FallbackReasonV1,
} from '../common/editor/video-motion-webgl2-v27.ts';
import type { UnifiedExactRenderFinishingNode } from '../common/editor/unified-exact-render-plan.ts';

export interface FramescaperSelectedMotionAcceleratorAdmissionFinishing {
	readonly accelerator: DisposableVideoMotionWebGl2AcceleratorV1 | null;
	readonly fallbackReason: VideoMotionWebGl2FallbackReasonV1 | null;
}

export function finishingNeedsMotionAccelerator(finishing: UnifiedExactRenderFinishingNode): boolean {
	const assignedStackIds = new Set(finishing.visualPresentations.flatMap(({ enabled, processorStackId }) => (
		enabled && processorStackId !== null ? [processorStackId] : []
	)));
	return finishing.processorStacks.some(({ id, processors }) => assignedStackIds.has(id) && processors.some(
		(processor) => processor.enabled && processor.kind === 'temporal-denoise' && processor.strength > 0,
	));
}

/** Lazy, non-visible admission boundary shared by selected preview and export. */
export async function createFramescaperSelectedMotionAcceleratorFinishing(
	createCanvas?: () => unknown,
): Promise<FramescaperSelectedMotionAcceleratorAdmissionFinishing> {
	const module = await import('../common/editor/video-motion-webgl2-v27.ts');
	let canvas: unknown;
	try {
		canvas = createCanvas?.() ?? globalThis.document?.createElement?.('canvas') ?? null;
	} catch {
		return Object.freeze({
			accelerator: null,
			fallbackReason: module.VIDEO_MOTION_WEBGL2_FALLBACK_REASONS_V1.canvasUnavailable,
		});
	}
	return module.createVideoMotionWebGl2AcceleratorAdmissionV1(canvas);
}
