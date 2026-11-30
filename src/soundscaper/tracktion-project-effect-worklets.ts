/* SPDX-License-Identifier: AGPL-3.0-only */

import type * as ProjectWorklets from '../common/editor/engine/effect-worklets.ts';
import type * as AiDenoiseNode from '../common/editor/engine/ai-denoise-node.ts';
import type * as AutoTuneNode from '../common/editor/engine/auto-tune-node.ts';
import type * as BandDynamicsNode from '../common/editor/engine/band-dynamics-node.ts';
import type * as StandardEffectNode from '../common/editor/engine/standard-effect-node.ts';

const workletIsLoaded = (): boolean => false;
const missingTracktionInsert = (): Error => new Error('Tracktion is required to process timeline effect racks.');
const requireTracktionInsert = (): Promise<never> => Promise.reject(missingTracktionInsert());
const refuseAudioNode = (): never => { throw missingTracktionInsert(); };
const disposeAudioNode = (): void => undefined;

export const isAudacityWorkletLoaded: typeof ProjectWorklets.isAudacityWorkletLoaded = workletIsLoaded;
export const isDynamicsWorkletLoaded: typeof ProjectWorklets.isDynamicsWorkletLoaded = workletIsLoaded;
export const isDelayWorkletLoaded: typeof ProjectWorklets.isDelayWorkletLoaded = workletIsLoaded;
export const isBitcrusherWorkletLoaded: typeof ProjectWorklets.isBitcrusherWorkletLoaded = workletIsLoaded;
export const getAudacityPffftWasmModule: typeof ProjectWorklets.getAudacityPffftWasmModule = () => undefined;

export const ensureProjectWorklets: typeof ProjectWorklets.ensureProjectWorklets = requireTracktionInsert;

export const isStandardEffectWorkletLoaded: typeof StandardEffectNode.isStandardEffectWorkletLoaded = workletIsLoaded;
export const ensureStandardEffectWorklet: typeof StandardEffectNode.ensureStandardEffectWorklet = requireTracktionInsert;
export const ensureStandardDelayRuntime: typeof StandardEffectNode.ensureStandardDelayRuntime = requireTracktionInsert;
export const createStandardEffectNode: typeof StandardEffectNode.createStandardEffectNode = refuseAudioNode;
export const disposeStandardEffectNode: typeof StandardEffectNode.disposeStandardEffectNode = disposeAudioNode;

export const isBandDynamicsWorkletLoaded: typeof BandDynamicsNode.isBandDynamicsWorkletLoaded = workletIsLoaded;
export const ensureBandDynamicsWorklet: typeof BandDynamicsNode.ensureBandDynamicsWorklet = requireTracktionInsert;
export const createBandDynamicsNode: typeof BandDynamicsNode.createBandDynamicsNode = refuseAudioNode;

export const ensureAutoTuneWorklet: typeof AutoTuneNode.ensureAutoTuneWorklet = requireTracktionInsert;
export const createAutoTuneNode: typeof AutoTuneNode.createAutoTuneNode = refuseAudioNode;
export const disposeAutoTuneNode: typeof AutoTuneNode.disposeAutoTuneNode = disposeAudioNode;

export const prepareAiDenoise: typeof AiDenoiseNode.prepareAiDenoise = requireTracktionInsert;
export const createAiDenoiseNode: typeof AiDenoiseNode.createAiDenoiseNode = refuseAudioNode;
export const disposeAiDenoiseNode: typeof AiDenoiseNode.disposeAiDenoiseNode = disposeAudioNode;
