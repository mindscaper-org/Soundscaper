/* SPDX-License-Identifier: AGPL-3.0-only */

import type { MidiNativeInstrument } from './midi-native-instrument.ts';
import type { NativePluginRegistryView } from './native-plugin-host-contract.ts';

export const TRACKTION_MIDI_INSTRUMENT = 'soundscaper-tracktion:midi-instrument';
export const TRACKTION_MIDI_PORT = 'soundscaper-tracktion:midi-instrument-port';
export const TRACKTION_MIDI_PORT_EVENT = 'soundscaper-tracktion-midi-instrument-port-v1';

export interface TracktionMidiInstrumentInstance extends Omit<MidiNativeInstrument, 'kind' | 'state'> {
	readonly instanceId: string;
}

export interface TracktionMidiInstrumentOpen {
	readonly installationId: string;
	readonly instanceId: string;
	readonly sampleRate: number;
}

export interface TracktionMidiInstrumentBridge {
	listNativePlugins(): Promise<NativePluginRegistryView>;
	allowInstallation(installationId: string, allowed: boolean): Promise<NativePluginRegistryView>;
	selectInstallation(installationId: string): Promise<NativePluginRegistryView>;
	openInstrument(request: TracktionMidiInstrumentOpen): Promise<TracktionMidiInstrumentInstance>;
	authorizeVendorWindow(instanceId: string): Promise<string | null>;
	closeInstrument(instanceId: string): Promise<boolean>;
}

export interface TracktionMidiInstrumentActions {
	listNativePlugins(): Promise<NativePluginRegistryView>;
	assign(trackId: string, installationId: string, isSelected: () => boolean): Promise<void>;
	openSettings(trackId: string, copy: Readonly<Record<string, string>>): Promise<void>;
}
