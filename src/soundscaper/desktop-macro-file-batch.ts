/* SPDX-License-Identifier: AGPL-3.0-only */
import type { createAudioEditorController } from '../common/editor/app.js';
import type { ControllerOptions } from '../common/editor/controller/composition/controller-options.ts';
import type { MacroFileBatchRequest, MacroFileBatchRow } from '../common/editor/controller/effects/macro-file-batch-service.ts';
import type { MacroAudioInput } from '../common/editor/macro-audio-input.ts';
import { selectedAudioComServerUrl } from '../common/editor/advanced-preferences.ts';

export interface MacroBatchInput { readonly id: string; readonly name: string }
export interface MacroBatchTarget { readonly batchId: string; readonly index: number; readonly name: string }
export type DesktopMacroFileBatchRequest = MacroFileBatchRequest<MacroBatchInput, MacroBatchTarget>;
export type DesktopMacroFileBatchAction = (request: DesktopMacroFileBatchRequest) => Promise<readonly MacroFileBatchRow[]>;
type Parent = ReturnType<typeof createAudioEditorController>;

const MAXIMUM_DECODE_CACHE_BYTES = 16 * 1024 * 1024;
const MAXIMUM_DECODE_CACHE_ENTRIES = 4;

/** Keep batch controller construction out of startup and bind its lifetime to the desktop editor. */
export function createDesktopMacroFileBatchBinding(parent: Parent, options: Pick<ControllerOptions,
	'fileService' | 'locale' | 'copy' | 'confirmFileSizeWarning' | 'confirmMonoConversion'>) {
	const fileService = options.fileService;
	if (!fileService?.isDesktop) return null;
	const active = new Map<AbortController, Promise<unknown>>();
	const applyToFiles: DesktopMacroFileBatchAction = async request => {
		request.signal.throwIfAborted();
		const batch = {
			...request,
			macro: structuredClone(request.macro),
			items: request.items.map(item => 'targets' in item
				? { input: { ...item.input }, targets: item.targets.map(target => ({ ...target })) }
				: { input: { ...item.input }, target: { ...item.target } }),
		};
		const savedMacros = structuredClone(parent.actions.macros.library.list());
		const cancellation = new AbortController();
		const signal = AbortSignal.any([batch.signal, cancellation.signal]);
		const operation = (async () => {
			const [{ runMacroFileBatch }, { createSoundscaperMacroFileSession }, { createMacroAudioInputResolver }] = await Promise.all([
				import('../common/editor/controller/effects/macro-file-batch-service.ts'),
				import('./macro-file-session.ts'),
				import('../common/editor/controller/effects/macro-audio-input-service.ts'),
			]);
			signal.throwIfAborted();
			const providedResolver = batch.resolveAudioInput;
			const inputResolver = providedResolver ?? createMacroAudioInputResolver(fileService,
				(bytes, sampleRate) => parent.engine.decodeAudioData(bytes, { sampleRate }));
			// Each script host admits its own copy. Bound all reusable built-in decodes to one input's byte limit.
			const recent = new Map<string, Readonly<{ input: MacroAudioInput; bytes: number }>>();
			let cachedBytes = 0;
			const resolveAudioInput: typeof inputResolver = async (key, sampleRate, inputSignal) => {
				try {
					if (providedResolver) return await inputResolver(key, sampleRate, inputSignal);
					inputSignal.throwIfAborted();
					const cacheKey = `${key}:${String(sampleRate)}`;
					const cached = recent.get(cacheKey);
					if (cached) {
						recent.delete(cacheKey);
						recent.set(cacheKey, cached);
						return cached.input;
					}
					const input = await inputResolver(key, sampleRate, inputSignal);
					const bytes = input.channels.reduce((sum, channel) => sum + channel.byteLength, 0);
					if (bytes > MAXIMUM_DECODE_CACHE_BYTES) return input;
					const previous = recent.get(cacheKey);
					if (previous) { recent.delete(cacheKey); cachedBytes -= previous.bytes; }
					for (const [oldest, entry] of recent) {
						if (recent.size < MAXIMUM_DECODE_CACHE_ENTRIES && cachedBytes + bytes <= MAXIMUM_DECODE_CACHE_BYTES) break;
						recent.delete(oldest);
						cachedBytes -= entry.bytes;
					}
					recent.set(cacheKey, { input, bytes });
					cachedBytes += bytes;
					return input;
				} catch (error) { if (error instanceof Error && error.name === 'AbortError') cancellation.abort(error); throw error; }
			};
			return runMacroFileBatch({ listSavedMacros: () => savedMacros, createSession: (input, sessionSignal) => createSoundscaperMacroFileSession(input, {
				...options, fileService, savedMacros, signal: sessionSignal,
				getAudiocomOrigin: () => selectedAudioComServerUrl(parent.getSnapshot().preferences),
			}) }, { ...batch, signal, resolveAudioInput });
		})();
		active.set(cancellation, operation);
		try { return await operation; } finally { active.delete(cancellation); }
	};
	return Object.freeze({ applyToFiles,
		cancel: (): void => { for (const cancellation of active.keys()) cancellation.abort(new DOMException('Batch cancelled.', 'AbortError')); },
		drain: async (): Promise<void> => { await Promise.allSettled(active.values()); },
	});
}
