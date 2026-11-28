/* SPDX-License-Identifier: AGPL-3.0-only */

import type { METER_SESSION_POLICY } from './strip-meter-session.ts';

export interface EbuLoudnessValue {
	readonly standard: string;
	readonly momentaryLufs: number | null;
	readonly shortTermLufs: number | null;
	readonly integratedLufs: number | null;
	readonly maximumMomentaryLufs: number | null;
	readonly maximumShortTermLufs: number | null;
	readonly loudnessRangeLu: number | null;
	readonly loudnessRangeStable: boolean;
	readonly truePeakDbtp: number;
	readonly maximumTruePeakDbtp: number | null;
	readonly measuredSeconds: number;
	readonly state: string;
}

export interface EbuMeterSnapshot {
	readonly peak: number;
	readonly rms: number;
	readonly dbfs: number;
	readonly loudness: EbuLoudnessValue;
}

export interface LoudnessHistoryEntry {
	readonly sequence: number;
	readonly measuredSeconds: number;
	readonly momentaryLufs: number | null;
	readonly shortTermLufs: number | null;
	readonly integratedLufs: number | null;
	readonly loudnessRangeLu: number | null;
	readonly truePeakDbtp: number;
}

export interface SessionLoudnessHistorySnapshot {
	readonly policy: typeof METER_SESSION_POLICY;
	readonly current: EbuMeterSnapshot;
	readonly history: readonly LoudnessHistoryEntry[];
}
