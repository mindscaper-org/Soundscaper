/* SPDX-License-Identifier: AGPL-3.0-only */

import type { EngineSourceBufferInput } from '../../../../engine/public-api.ts';
import { isSoundscaperProductionProject } from '../../../../project-schema-version.ts';
import type { SourceProvenanceV1 } from '../../../../source-provenance.ts';
import { createImportedAudioContentIdentityWriter } from '../../../import/imported-audio-content-identity.ts';
import type { MixRenderPlan } from '../../mix-render-model.ts';
import type { ControllerProject, ControllerSource, DerivedSourceRecord, SourceStoragePort, SourceWriter } from '../../track-domain-types.ts';
import type { DerivedSourceService } from '../derived-audio/derived-source-service.ts';
import { createNormalizingMixRenderPacketSink } from './mix-render-channel-normalizer.ts';

interface StreamingSourceWriter {
	readonly channelCount: number;
	readonly framesWritten: number;
	write(channels: Float32Array[]): Promise<unknown> | unknown;
	commit(metadata?: Readonly<Record<string, unknown>>): Promise<unknown>;
	abort(reason?: unknown): Promise<unknown> | unknown;
}

interface MixRenderEngine {
	loadProject(project: ControllerProject, sourceBuffers: EngineSourceBufferInput): void;
	renderMixToSink(options: Readonly<Record<string, unknown>>): Promise<Readonly<{
		sampleRate?: unknown;
		channelCount?: unknown;
		frameCount?: unknown;
	}>>;
	dispose(): Promise<unknown> | unknown;
}

export interface MixRenderStreamingDependencies {
	readonly derivedSources: DerivedSourceService;
	readonly store: Pick<SourceStoragePort, 'beginSourceWrite'>;
	readonly sourceBuffers: EngineSourceBufferInput;
	readonly sourceChunkFrames: number;
	createId(prefix: string): string;
	createRenderEngine(): MixRenderEngine;
	createStreamingWriter(writer: SourceWriter): StreamingSourceWriter;
	prepareCommittedTimePitchCaches(project: ControllerProject): Promise<unknown>;
	activateStoredSource(source: ControllerSource, metadata: unknown): Promise<unknown>;
}

export async function persistStreamedMixSource(
	dependencies: MixRenderStreamingDependencies,
	project: ControllerProject,
	name: string,
	plan: MixRenderPlan,
	options: { readonly includeTrackPan: boolean; readonly provenance: SourceProvenanceV1 | undefined; readonly authenticate: boolean },
	assertCurrent: () => void,
	invalidAudio: () => Error,
): Promise<DerivedSourceRecord> {
	const sampleRate = project.sampleRate;
	const sourceId = dependencies.createId('mixed-source');
	const renderEngine = dependencies.createRenderEngine();
	let rawWriter: SourceWriter | null = null;
	let writer: StreamingSourceWriter | null = null;
	let committed = false;
	try {
		await dependencies.prepareCommittedTimePitchCaches(project);
		assertCurrent();
		rawWriter = await dependencies.store.beginSourceWrite(sourceId, {
			name,
			mimeType: 'audio/wav',
			sampleRate,
			channelCount: plan.outputChannelCount,
			chunkFrames: dependencies.sourceChunkFrames,
		});
		assertCurrent();
		const identityWriter = options.authenticate
			? createImportedAudioContentIdentityWriter(rawWriter, dependencies.sourceChunkFrames) : null;
		writer = dependencies.createStreamingWriter(identityWriter ?? rawWriter);
		rawWriter = null;
		const sink = createNormalizingMixRenderPacketSink(
			writer,
			plan.outputChannelCount,
			invalidAudio,
		);
		renderEngine.loadProject(project, dependencies.sourceBuffers);
		const result = await renderEngine.renderMixToSink({
			sink,
			startFrame: plan.startFrame,
			endFrame: plan.endFrame,
			includeTail: plan.tailFrames ? plan.tailFrames / sampleRate : false,
			includeMaster: false,
			includeTrackPan: options.includeTrackPan,
			respectMuteSolo: isSoundscaperProductionProject(project),
			preRollFrames: plan.preRollFrames,
			outputFrames: plan.outputFrames,
			sampleRate,
		});
		assertCurrent();
		if (Number(result.sampleRate) !== sampleRate
			|| Number(result.channelCount) !== sink.inputChannelCount
			|| Number(result.frameCount) !== plan.outputFrames
			|| writer.channelCount !== plan.outputChannelCount
			|| writer.framesWritten !== plan.outputFrames) {
			throw invalidAudio();
		}
		const metadata = await writer.commit({
			sampleRate,
			channelCount: plan.outputChannelCount,
			chunkFrames: dependencies.sourceChunkFrames,
		});
		committed = true;
		assertCurrent();
		const source: ControllerSource = Object.freeze({
			id: sourceId,
			storageKey: sourceId,
			name,
			mimeType: 'audio/wav',
			frameCount: plan.outputFrames,
			channelCount: plan.outputChannelCount,
			sampleRate,
			originalSampleRate: sampleRate,
			sampleFormat: 'float32',
			chunkFrames: dependencies.sourceChunkFrames,
			opaqueExtensions: {},
			...identityWriter?.contentIdentity(plan.outputFrames),
			...(options.provenance ? { provenance: options.provenance } : {}),
		});
		await dependencies.activateStoredSource(source, metadata);
		assertCurrent();
		return Object.freeze({ source, buffer: null, channels: null });
	} catch (error) {
		if (committed) {
			await dependencies.derivedSources.rollbackDerivedSources([{
				source: streamedSourcePlaceholder(
					sourceId,
					name,
					plan.outputFrames,
					plan.outputChannelCount,
					sampleRate,
				),
			}]);
		} else {
			await Promise.resolve((writer ?? rawWriter)?.abort(error)).catch(() => undefined);
		}
		throw error;
	} finally {
		await Promise.resolve(renderEngine.dispose()).catch(() => undefined);
	}
}

function streamedSourcePlaceholder(
	id: string,
	name: string,
	frameCount: number,
	channelCount: number,
	sampleRate: number,
): ControllerSource {
	return {
		id,
		storageKey: id,
		name,
		mimeType: 'audio/wav',
		frameCount,
		channelCount,
		sampleRate,
		originalSampleRate: sampleRate,
	};
}
