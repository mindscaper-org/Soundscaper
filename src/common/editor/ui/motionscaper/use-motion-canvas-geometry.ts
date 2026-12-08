/* SPDX-License-Identifier: AGPL-3.0-only */
import { useEffect, useMemo, useState } from 'react';
import { motionscaperCanvasScene, type MotionCanvasScene } from '../../../../motionscaper/editor-canvas-transform.ts';
import type { MotionscaperProject } from '../../../../motionscaper/editor-project-types.ts';
import { loadMotionscaperAssetBytes, type MotionAssetReader } from '../../../../motionscaper/editor-render-resources.ts';
import { createMotionExpressionAudioPreparation, motionProjectUsesAudioAmplitude } from '../../motion-expression-audio-preparation.ts';
import type { MotionPreparedExpressionAudio } from '../../motion-expression-audio-capability.ts';
import { createMotionMediaProvider } from '../../motion-media-provider.ts';
import type { Rational } from '../../timeline-time.ts';

interface GeometryRequest { readonly project: MotionscaperProject; readonly compositionId: string; readonly frame: Rational }
interface GeometryModel { readonly scene: MotionCanvasScene | null; readonly error: string | null; readonly preparedAudio?: MotionPreparedExpressionAudio }
const pending: GeometryModel = { scene: null, error: null };
const failure = (error: unknown): GeometryModel => ({ scene: null, error: error instanceof Error ? error.message : String(error) });

export function useMotionCanvasGeometry(request: GeometryRequest, store: MotionAssetReader): GeometryModel {
	const needsAudio = useMemo(() => motionProjectUsesAudioAmplitude(request.project), [request.project]);
	const synchronous = useMemo(() => {
		if (needsAudio) return null;
		try { return { scene: motionscaperCanvasScene(request), error: null }; } catch (error) { return failure(error); }
	}, [needsAudio, request]);
	const [completed, setCompleted] = useState<Readonly<{ request: GeometryRequest; store: MotionAssetReader; model: GeometryModel }> | null>(null);
	useEffect(() => {
		if (!needsAudio) return;
		const cancellation = new AbortController();
		const provider = createMotionMediaProvider({ loadAsset: (asset, signal) => loadMotionscaperAssetBytes(asset, store, signal) });
		const publish = (model: GeometryModel) => { if (!cancellation.signal.aborted) setCompleted({ request, store, model }); };
		void (async () => {
			try {
				const preparation = createMotionExpressionAudioPreparation({ project: request.project, provider });
				try {
					publish(await preparation.evaluate(expression => ({ scene: motionscaperCanvasScene({ ...request, expression }), error: null, preparedAudio: expression.preparedAudio }), cancellation.signal));
				} finally { preparation.dispose(); }
			} catch (error) { publish(failure(error)); }
		})();
		return () => { cancellation.abort(); provider.dispose(); };
	}, [needsAudio, request, store]);
	return synchronous ?? (completed?.request === request && completed.store === store ? completed.model : pending);
}
