/* SPDX-License-Identifier: AGPL-3.0-only */

import { createEnvelopeValueEvaluator } from '../automation.js';
import type { ClipSchedulePlan } from './clip-schedule-plan.ts';
import type { EngineClip, EngineEnvelopePoint } from './types.ts';

type Evaluator = (frame: number) => number;
interface PreparedEnvelope { readonly clip: EngineClip; readonly duration: number; readonly evaluate: Evaluator }
interface CachedCurve {
	readonly duration: number;
	readonly points: readonly EngineEnvelopePoint[];
	readonly evaluate: Evaluator;
}
const curves = new WeakMap<readonly EngineEnvelopePoint[], CachedCurve>();
const unity: Evaluator = () => 1;
const prepared = new WeakMap<object, PreparedEnvelope>();

export function prepareClipScheduleEnvelopes(plans: ClipSchedulePlan[]): ClipSchedulePlan[] {
	for (const plan of plans) {
		const evaluate = evaluateCurve(plan.clip, plan.duration);
		prepared.set(plan, { clip: plan.clip, duration: plan.duration, evaluate });
	}
	return plans;
}

export function clipEnvelopeEvaluator(options: object, clip: EngineClip, duration: number): Evaluator {
	const owned = prepared.get(options);
	return owned?.clip === clip && owned.duration === duration ? owned.evaluate
		: evaluateCurve(clip, duration);
}

function evaluateCurve(clip: EngineClip, duration: number): Evaluator {
	const envelope: readonly EngineEnvelopePoint[] = Array.isArray(clip.envelope) ? clip.envelope : [];
	if (!envelope.length && Number.isFinite(duration) && duration > 0) return unity;
	const cached = curves.get(envelope);
	if (cached?.duration === duration && samePoints(cached.points, envelope)) return cached.evaluate;
	const points = Array.from(envelope, point => ({ frame: point?.frame, value: point?.value }));
	const evaluate = createEnvelopeValueEvaluator(points, duration) as Evaluator;
	curves.set(envelope, { duration, points, evaluate });
	return evaluate;
}

function samePoints(previous: readonly EngineEnvelopePoint[], current: readonly EngineEnvelopePoint[]): boolean {
	if (previous.length !== current.length) return false;
	return previous.every((point, index) => Object.is(point.frame, current[index]?.frame)
		&& Object.is(point.value, current[index]?.value));
}
