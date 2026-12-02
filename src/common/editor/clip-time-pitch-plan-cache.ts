/* SPDX-License-Identifier: AGPL-3.0-only */

import { deriveClipTimePitchCachePlan } from './clip-time-pitch-cache-plan.js';
import { linkedSourceContentDigest } from './linked-source-cache-content.ts';

type Plan = ReturnType<typeof deriveClipTimePitchCachePlan>;
type Source = Parameters<typeof linkedSourceContentDigest>[1];
interface PlanOptions {
	readonly signal?: AbortSignal;
	readonly immutableInputs?: boolean;
	readonly algorithmRevision?: string;
	readonly projectSampleRate?: number;
	readonly sampleRate?: number;
	readonly maximumOutputBytes?: number;
}
interface CachedPlan {
	readonly source: Source;
	readonly digest: string | undefined;
	readonly revision: string | undefined;
	readonly sampleRate: number | undefined;
	readonly limit: number;
	readonly plan: Plan;
}

const plans = new WeakMap<object, CachedPlan>();

export async function prepareClipTimePitchPlan(store: Parameters<typeof linkedSourceContentDigest>[0],
	clip: unknown, source: Source, options: PlanOptions, defaultLimit: number): Promise<Awaited<Plan>> {
	// Linked originals may change bytes without changing their document ID.
	const digest = await linkedSourceContentDigest(store, source, options.signal);
	const limit = options.maximumOutputBytes ?? defaultLimit;
	const sampleRate = options.projectSampleRate ?? options.sampleRate;
	const revision = options.algorithmRevision;
	const derive = (): Plan => deriveClipTimePitchCachePlan(clip, source, {
		algorithmRevision: revision, projectSampleRate: sampleRate, maximumOutputBytes: limit, sourceContentSha256: digest,
	});
	if (!options.immutableInputs || !clip || typeof clip !== 'object') return derive();
	const existing = plans.get(clip);
	if (existing?.source === source && existing.digest === digest && existing.revision === revision
		&& existing.sampleRate === sampleRate && existing.limit === limit) return existing.plan;
	const plan = derive();
	const entry = { source, digest, revision, sampleRate, limit, plan };
	plans.set(clip, entry);
	void plan.catch(() => { if (plans.get(clip) === entry) plans.delete(clip); });
	return plan;
}
