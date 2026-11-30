/* SPDX-License-Identifier: AGPL-3.0-only */
import { midiNativeInstallationId } from '../../midi-native-installation-id.ts';
import { readMidiTrack, type MidiInstrument } from '../../midi-model.ts';
import { normalizeMidiNativeInstrument, type MidiNativeInstrument } from '../../midi-native-instrument.ts';
import { registerMidiInstrumentProvider, type MidiInstrumentSession } from '../../engine/midi-audio-renderer.ts';
import { acceptNativeMidiPort, createNativeMidiRpc, expectNativeMidiPort } from '../../native-midi-port.ts';
import type { NativePluginInstanceProjectionV1, NativePluginProjectStateV1, NativePluginRegistryView, SoundscaperNativePluginHostBridgeV1 } from '../../native-plugin-host-contract.ts';
import type { EditorProjectToken } from '../shared/lifecycle.ts';
type SoundscaperNativeServicesBridge = SoundscaperNativePluginHostBridgeV1 & { listNativePlugins(): Promise<NativePluginRegistryView> };

interface MidiController {
	readonly project?: unknown;
	getSnapshot(): Readonly<{ selectedTrackId?: string | null }>;
	captureProjectGeneration(projectId: string): EditorProjectToken;
	assertProjectGeneration(token: EditorProjectToken): void;
	readonly actions: { readonly midi?: { setInstrument(trackId: string, instrument: MidiInstrument): Promise<unknown> } };
}
interface Options {
	readonly bridge: SoundscaperNativeServicesBridge;
	readonly controller?: MidiController | null;
	readonly windowValue?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
}
interface Core { readonly bridge: SoundscaperNativeServicesBridge; dispose(): Promise<void> }
type InstrumentIdentity = Pick<NativePluginInstanceProjectionV1, 'instanceId' | 'format' | 'stablePluginId' | 'binarySha256'>;
interface Session<Identity extends InstrumentIdentity> {
	readonly instance: Identity & { readonly latencySamples: number };
	readonly rpc: ReturnType<typeof createNativeMidiRpc>;
	close(): Promise<void>;
}

/** Instruments use isolated source renders; existing rack effects keep their realtime lifecycle. */
export function withSoundscaperNativeMidiBridge<T extends Core>(options: Options, core: T): T {
	const raw = options.bridge, controller = options.controller;
	const assignments = new Map<string, { trackId: string; projectId: unknown; instrument: MidiNativeInstrument }>();
	const runtime = createNativeMidiInstrumentSessions({
		open: (installationId, instanceId, sampleRate) => raw.instantiateNativePlugin({ installationId, instanceId, sampleRate }),
		close: instanceId => raw.closeNativePluginInstance({ instanceId }),
	}, 'soundscaper-native-plugin-rpc-port-v1', options.windowValue);
	const unregister = registerMidiInstrumentProvider(runtime.render);
	let disposal: Promise<void> | undefined;
	const bridge: SoundscaperNativeServicesBridge = { ...core.bridge,
		async instantiateNativePlugin(request) {
			if (typeof raw.listNativePlugins !== 'function') return core.bridge.instantiateNativePlugin(request);
			const trackId = controller?.getSnapshot().selectedTrackId;
			const project = controller?.project as { id?: unknown; sampleRate?: number; tracks?: readonly { id: string }[] } | undefined;
			const token = typeof project?.id === 'string' ? controller?.captureProjectGeneration(project.id) : null;
			const originalInstrument = readMidiTrack(project?.tracks?.find(track => track.id === trackId))?.instrument;
			const assertCurrent = () => {
				if (token) controller?.assertProjectGeneration(token);
				const current = controller?.project as typeof project;
				const instrument = readMidiTrack(current?.tracks?.find(track => track.id === trackId))?.instrument;
				if (current?.id !== project?.id || current?.sampleRate !== project?.sampleRate
					|| controller?.getSnapshot().selectedTrackId !== trackId || JSON.stringify(instrument) !== JSON.stringify(originalInstrument)) {
					throw new Error('The native plug-in selection changed.');
				}
			};
			const registry = await raw.listNativePlugins();
			assertCurrent();
			const entry = registry.entries.find(entry => entry.installations.some(item => item.installationId === request.installationId));
			if (entry?.classification !== 'instrument') return core.bridge.instantiateNativePlugin(request);
			const track = project?.tracks?.find(track => track.id === trackId);
			if (!trackId || !readMidiTrack(track) || !controller?.actions.midi) throw new Error('Select a MIDI track before assigning a native instrument.');
			const session = await runtime.open(request.installationId, project?.sampleRate ?? 48_000);
			try {
				const old = readMidiTrack(track)?.instrument;
				if (old && typeof old !== 'string' && old.binarySha256 === session.instance.binarySha256
					&& old.stablePluginId === session.instance.stablePluginId && old.state) await session.rpc.request('load-state', { bytes: decodeNativeMidiState(old.state) });
				const state = await session.rpc.request('save-state');
				const instrument = normalizeMidiNativeInstrument({ kind: 'native', ...session.instance, name: entry.name, state: encodeNativeMidiState(state.bytes) });
				if (runtime.isClosing()) throw new Error('The project changed before instrument assignment.');
				assertCurrent();
				await controller.actions.midi.setInstrument(trackId, instrument);
				assignments.set(session.instance.instanceId, { trackId, projectId: project?.id, instrument });
				return { ...session.instance, classification: 'instrument' };
			} catch (error) { await session.close(); throw error; }
		},
		async persistNativePluginState(request) {
			const assignment = assignments.get(request.instanceId);
			if (!assignment) return core.bridge.persistNativePluginState(request);
			const state = await runtime.get(request.instanceId)!.rpc.request('save-state');
			const persisted = await (raw.persistNativePluginState as (request: unknown) => ReturnType<typeof raw.persistNativePluginState>)({ ...request, ...state });
			await updateAssignment(request.instanceId, encodeNativeMidiState(state.bytes));
			return persisted;
		},
		async restoreNativePluginState(request) {
			if (!assignments.has(request.instanceId)) return core.bridge.restoreNativePluginState(request);
			const restored = await raw.restoreNativePluginState(request) as unknown as { projectState: NativePluginProjectStateV1; bytes: Uint8Array };
			await runtime.get(request.instanceId)!.rpc.request('load-state', { bytes: restored.bytes });
			await updateAssignment(request.instanceId, encodeNativeMidiState(restored.bytes));
			return { projectState: restored.projectState };
		},
		async captureNativePluginPreset(request) {
			if (!assignments.has(request.instanceId)) {
				if (!core.bridge.captureNativePluginPreset) throw new Error('Native preset capture is unavailable.');
				return await core.bridge.captureNativePluginPreset(request);
			}
			const project = controller?.project;
			const state = await runtime.get(request.instanceId)!.rpc.request('save-state');
			if (controller?.project !== project) throw new Error('The native instrument assignment changed.');
			return { bytes: decodeNativeMidiState(encodeNativeMidiState(state.bytes)) };
		},
		async restoreNativePluginPreset(request) {
			if (!assignments.has(request.instanceId)) {
				if (!core.bridge.restoreNativePluginPreset) throw new Error('Native preset restore is unavailable.');
				return await core.bridge.restoreNativePluginPreset(request);
			}
			const project = controller?.project;
			encodeNativeMidiState(request.bytes);
			await runtime.get(request.instanceId)!.rpc.request('load-state', { bytes: request.bytes });
			if (controller?.project !== project) throw new Error('The native instrument assignment changed.');
			return await bridge.persistNativePluginState({ instanceId: request.instanceId, generation: 1 });
		},
		async closeNativePluginInstance(request) {
			const session = runtime.get(request.instanceId);
			if (!session) return core.bridge.closeNativePluginInstance(request);
			await session.close(); assignments.delete(request.instanceId); return true;
		},
	};
	return { ...core, bridge: { ...core.bridge, ...bridge }, dispose() {
		if (disposal) return disposal;
		unregister();
		const pending = runtime.dispose().finally(() => core.dispose());
		disposal = pending;
		void pending.catch(() => { if (disposal === pending) disposal = undefined; });
		return pending;
	} };

	async function updateAssignment(instanceId: string, state: string): Promise<void> {
		const assignment = assignments.get(instanceId)!;
		const project = controller?.project as { id?: unknown; tracks?: readonly { id: string }[] } | undefined;
		const current = readMidiTrack(project?.tracks?.find(track => track.id === assignment.trackId))?.instrument;
		if (project?.id !== assignment.projectId || !current || typeof current === 'string'
			|| JSON.stringify(current) !== JSON.stringify(assignment.instrument)) throw new Error('The native instrument assignment changed.');
		const instrument = { ...assignment.instrument, state };
		await controller?.actions.midi?.setInstrument(assignment.trackId, instrument);
		assignment.instrument = instrument;
	}
}

/** Isolated MIDI processing and state control shared by the desktop plug-in authoring and source renderer. */
export function createNativeMidiInstrumentSessions<Identity extends InstrumentIdentity>(port: Readonly<{
	open(installationId: string, instanceId: string, sampleRate: number): Promise<Identity>;
	close(instanceId: string): Promise<unknown>;
}>, portEvent: string, windowPort?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null) {
	const sessions = new Map<string, Session<Identity>>();
	const failedOpenIds = new Set<string>();
	const windowValue = windowPort ?? (typeof window === 'undefined' ? null : window);
	let closing = false;
	let disposal: Promise<void> | null = null;
	const openings = new Set<Promise<Session<Identity>>>();
	const receive = (event: Event) => {
		const message = event as MessageEvent<{ type?: string; offer?: unknown }>;
		if (message.source !== windowValue || message.data?.type !== portEvent) return;
		acceptNativeMidiPort(message.data.offer, Array.from(message.ports));
	};
	windowValue?.addEventListener('message', receive);

	return { open, render, get: (id: string) => sessions.get(id), isClosing: () => closing, dispose };

	async function render(instrument: MidiNativeInstrument, sampleRate: number): Promise<MidiInstrumentSession> {
		const session = await open(installationId(instrument), sampleRate);
		try {
			if (session.instance.format !== instrument.format || session.instance.stablePluginId !== instrument.stablePluginId
				|| session.instance.binarySha256 !== instrument.binarySha256) throw new Error('The native instrument identity changed.');
			if (instrument.state) await session.rpc.request('load-state', { bytes: decodeNativeMidiState(instrument.state) });
			const topology = await session.rpc.request('topology');
			const inputs = bounded(topology.inputChannels, 0, 32), outputs = bounded(topology.outputChannels, 1, 32);
			return { channelCount: outputs, latencyFrames: session.instance.latencySamples,
				async process(frames, events) {
					const answer = await session.rpc.request('process-midi', { frameCount: frames, events,
						input: Array.from({ length: inputs }, () => new Float32Array(frames)),
						output: Array.from({ length: outputs }, () => new Float32Array(frames)) });
					if (answer.reportedLatencyFrames !== session.instance.latencySamples) throw new Error('Native instrument latency changed during rendering.');
					return answer.output as Float32Array<ArrayBuffer>[];
				}, close: () => session.close() };
		} catch (error) { await session.close(); throw error; }
	}

	function dispose(): Promise<void> {
		if (disposal) return disposal;
		closing = true;
		disposal = (async () => {
			await Promise.allSettled([...openings]);
			const results = await Promise.allSettled([...sessions.values()].map(session => session.close()).concat([...failedOpenIds].map(closeFailedOpen)));
			windowValue?.removeEventListener('message', receive);
			const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : []);
			if (failures.length) throw new AggregateError(failures, 'Native instrument cleanup failed.');
		})();
		const pending = disposal;
		void pending.catch(() => { if (disposal === pending) disposal = null; });
		return pending;
	}

	function open(installationId: string, sampleRate: number): Promise<Session<Identity>> {
		const pending = openSession(installationId, sampleRate);
		openings.add(pending);
		void pending.then(() => { openings.delete(pending); }, () => { openings.delete(pending); });
		return pending;
	}

	async function openSession(installationId: string, sampleRate: number): Promise<Session<Identity>> {
		if (closing) throw new Error('Native instrument runtime is closing.');
		const instanceId = `midi-instrument-${crypto.randomUUID()}`;
		const offer = expectNativeMidiPort(instanceId);
		let openedRpc: ReturnType<typeof createNativeMidiRpc> | null = null;
		try {
			const opened = await port.open(installationId, instanceId, sampleRate);
			if (opened.instanceId !== instanceId) throw new Error('The native instrument instance identity changed.');
			const rpc = createNativeMidiRpc(instanceId, await offer.promise); openedRpc = rpc;
			const latency = await rpc.request('latency');
			const instance = { ...opened, latencySamples: bounded(latency.reportedLatencyFrames, 0, 1_048_576) };
			const session = { instance, rpc, async close() {
				if (!sessions.has(instanceId)) return;
				await port.close(instanceId); rpc.close(); sessions.delete(instanceId);
			} };
			if (closing) throw new Error('Native instrument runtime is closing.');
			sessions.set(instanceId, session); return session;
		} catch (error) {
			openedRpc?.close(); offer.cancel(); failedOpenIds.add(instanceId);
			await closeFailedOpen(instanceId).catch(() => undefined); throw error;
		}
	}
	async function closeFailedOpen(instanceId: string): Promise<void> {
		await port.close(instanceId); failedOpenIds.delete(instanceId);
	}
}

function bounded(value: unknown, minimum: number, maximum: number): number {
	if (!Number.isInteger(value) || Number(value) < minimum || Number(value) > maximum) throw new RangeError('Unsupported native instrument channel topology.');
	return Number(value);
}
export function encodeNativeMidiState(value: unknown): string {
	if (!(value instanceof Uint8Array) || value.byteLength > 12 * 1024 * 1024) throw new RangeError('Native MIDI instrument state exceeds 12 MiB.');
	let text = '';
	for (let offset = 0; offset < value.length; offset += 8192) text += String.fromCharCode(...value.subarray(offset, offset + 8192));
	return btoa(text);
}
export function decodeNativeMidiState(value: string): Uint8Array { return Uint8Array.from(atob(value), character => character.charCodeAt(0)); }
export function installationId(instrument: Pick<MidiNativeInstrument, 'binarySha256' | 'stablePluginId'>): string {
	return midiNativeInstallationId(instrument);
}
