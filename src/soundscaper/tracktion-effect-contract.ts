/* SPDX-License-Identifier: AGPL-3.0-only */

import type { NativePluginParameterDescriptor } from '../common/editor/native-plugin-parameters.ts';

export interface TracktionEffectSlot {
	readonly id: string;
	readonly name: string;
	readonly format: string;
}

export interface TracktionEffectPage {
	readonly revision: number;
	readonly slots: readonly TracktionEffectSlot[];
	readonly nextOffset: number | null;
}

export interface TracktionEffectInstallation extends TracktionEffectSlot {
	readonly vendor: string;
	readonly allowed: boolean;
	readonly stableId?: string;
}

export interface TracktionSavedEffectIdentity {
	readonly format: string;
	readonly stableId: string;
	readonly sha256: string;
}

export interface TracktionSavedEffectAvailability {
	checkSavedPlaybackEffects(effects: readonly TracktionSavedEffectIdentity[]): Promise<readonly boolean[]>;
}

export interface TracktionCapturedEffectState {
	readonly bytes: Uint8Array;
	readonly latencyFrames: number;
}

export interface TracktionInitialEffectState extends TracktionCapturedEffectState {
	readonly identity: TracktionSavedEffectIdentity;
}

export interface TracktionEffectParameter extends NativePluginParameterDescriptor {
	readonly value: number;
}

export interface TracktionEffectParameterChange {
	readonly index: number;
	readonly value: number;
}

export interface TracktionEffectStateRequest {
	readonly identity: TracktionSavedEffectIdentity;
	readonly sampleRate: number;
	readonly bytes: Uint8Array;
}

export interface TracktionEffectParameterUpdate extends TracktionEffectStateRequest {
	readonly changes: readonly TracktionEffectParameterChange[];
}

export interface TracktionEffectAuthoringBridge {
	catalog(): Promise<readonly TracktionEffectInstallation[]>;
	scan(): Promise<readonly TracktionEffectInstallation[]>;
	initialize(request: Readonly<{ installationId: string; sampleRate: number }>): Promise<TracktionInitialEffectState | null>;
	parameters(request: TracktionEffectStateRequest): Promise<readonly TracktionEffectParameter[]>;
	updateParameters(request: TracktionEffectParameterUpdate): Promise<TracktionCapturedEffectState>;
	readonly vendor?: Readonly<{
		open(request: TracktionEffectStateRequest): Promise<string | null>;
		close(id: string, save: boolean): Promise<TracktionCapturedEffectState | null>;
	}>;
}

type Track = Readonly<{ revision: number; trackId: string }>;

export type TracktionEffectEdit = Track & (
	| Readonly<{ kind: 'offlineEffects'; offset: number }>
	| Readonly<{ kind: 'removeOfflineEffect'; slotId: string }>
);

export type TracktionEffectCommand = TracktionEffectEdit
	| Readonly<{ kind: 'offlineEffectCatalog' }>
	| Readonly<{ kind: 'scanOfflineEffects' }>
	| (Track & Readonly<{ kind: 'addOfflineEffect'; installationId: string }>);
