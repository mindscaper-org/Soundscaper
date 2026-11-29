/* SPDX-License-Identifier: AGPL-3.0-only */

import type * as ProjectWorklets from '../common/editor/engine/effect-worklets.ts';

const workletIsLoaded = (): boolean => false;

export const isAudacityWorkletLoaded: typeof ProjectWorklets.isAudacityWorkletLoaded = workletIsLoaded;
export const isDynamicsWorkletLoaded: typeof ProjectWorklets.isDynamicsWorkletLoaded = workletIsLoaded;
export const isDelayWorkletLoaded: typeof ProjectWorklets.isDelayWorkletLoaded = workletIsLoaded;
export const isBitcrusherWorkletLoaded: typeof ProjectWorklets.isBitcrusherWorkletLoaded = workletIsLoaded;
export const getAudacityPffftWasmModule: typeof ProjectWorklets.getAudacityPffftWasmModule = () => undefined;

export const ensureProjectWorklets: typeof ProjectWorklets.ensureProjectWorklets = () => (
	Promise.reject(new Error('Tracktion is required to process timeline effect racks.'))
);
