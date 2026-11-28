/* SPDX-License-Identifier: AGPL-3.0-only */

export const TRACKTION_MAX_INPUT_SAMPLES = 8192;

export interface TracktionLiveInput {
	readonly channelCount: number;
	readonly sampleRate: number;
}

export interface TracktionLiveInputDescriptor extends TracktionLiveInput {
	readonly id: string;
}

export interface TracktionLiveInputPacket {
	readonly frame: number;
	readonly frames: number;
	readonly ended: boolean;
	readonly data: ArrayBuffer;
}

export interface TracktionDesktopLiveInput {
	openCapture(request: TracktionLiveInputDescriptor): Promise<TracktionLiveInput>;
	readCapture(request: Readonly<{ id: string; frames: number }>): Promise<TracktionLiveInputPacket>;
	closeCapture(id: string): Promise<void>;
}
