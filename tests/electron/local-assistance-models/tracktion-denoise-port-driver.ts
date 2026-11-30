/* SPDX-License-Identifier: AGPL-3.0-only */

import type { Page } from '@playwright/test';
import project from './fixtures/tracktion-denoise-project.json' with { type: 'json' };

interface DenoiseOptions {
	readonly sampleRate: number;
	readonly channels: number;
	readonly speechBase64: string;
}

interface TracktionDiagnosticBridge {
	beginPlaybackArchive(value: { maximumBytes: number; playbackRate: 1; pcm: true }): Promise<{ writeId: string; chunkSize: number }>;
	writePlaybackArchive(value: { writeId: string; offset: number; bytes: Uint8Array }): Promise<{ nextOffset: number }>;
	finishPlaybackArchive(id: string): Promise<{ result: { sessionId: string } }>;
	abortPlaybackArchive(id: string): Promise<unknown>;
	request(value: { kind: string; sessionId: string; sampleRate?: number; frame?: number; blocks?: number }):
		Promise<{ ready?: boolean; playing?: boolean; frames?: number; pcm?: ArrayBuffer }>;
}

/** Read the packaged native graph through the hosted output used by the editor's recording clock. */
export async function exerciseTracktionDenoisingPorts(page: Page, options: DenoiseOptions) {
	return page.evaluate(async ({ sampleRate, channels, speechBase64, projectDocument }) => {
		const { soundscaperTracktion: desktop } = globalThis as { soundscaperTracktion?: TracktionDiagnosticBridge };
		if (!desktop) throw new Error('The packaged Tracktion playback bridge is missing.');
		const context = new OfflineAudioContext(1, 1, sampleRate);
		const bytes = Uint8Array.from(atob(speechBase64), character => character.charCodeAt(0));
		const decoded = await context.decodeAudioData(bytes.buffer);
		const speech = decoded.getChannelData(0);
		const totalFrames = sampleRate * 4;
		if (speech.length < totalFrames) throw new Error('The speech fixture is too short.');
		const source = projectDocument.sources[0]!, clip = projectDocument.clips[0]!;
		projectDocument.sampleRate = sampleRate;
		Object.assign(source, { sampleRate, originalSampleRate: sampleRate, channelCount: channels, frameCount: totalFrames });
		Object.assign(clip, { sourceDurationFrames: totalFrames, durationFrames: totalFrames });
		projectDocument.mixer.edges[0]!.channelMap = [0, channels - 1];
		const floatSamples = new Float32Array(totalFrames * channels);
		for (let frame = 0; frame < totalFrames; frame++) {
			const cleaned = speech[frame]! * .75;
			const noise = .035 * Math.sin(frame * 1.853 + .001 * frame);
			floatSamples[frame * channels] = cleaned + noise;
			if (channels === 2) floatSamples[frame * 2 + 1] = cleaned * .8 - noise;
		}
		const clock = { delay(ms: number) { return new Promise<void>(resolve => setTimeout(resolve, ms)); } };
		const effects = clip.effects;
		const requirements = projectDocument.featureRequirements.requirements;
		const passes = [];
		for (const enabled of [false, true]) {
			clip.effects = enabled ? effects : [];
			projectDocument.featureRequirements.requirements = enabled ? requirements : [];
			const document = new TextEncoder().encode(JSON.stringify(projectDocument));
			// TPCM followed by the project document and a canonical mono/stereo Float32 RIFF source.
			const dataBytes = floatSamples.byteLength;
			const archive = new Uint8Array(8 + document.byteLength + 44 + dataBytes);
			const prefix = new DataView(archive.buffer);
			prefix.setUint32(0, 0x4d435054, true);
			prefix.setUint32(4, document.byteLength, true);
			archive.set(document, 8);
			const wave = new DataView(archive.buffer, 8 + document.byteLength);
			wave.setUint32(0, 0x52494646);
			wave.setUint32(4, dataBytes + 36, true);
			wave.setUint32(8, 0x57415645);
			wave.setUint32(12, 0x666d7420);
			wave.setUint32(16, 16, true);
			wave.setUint16(20, 3, true);
			wave.setUint16(22, channels, true);
			wave.setUint32(24, sampleRate, true);
			wave.setUint32(28, sampleRate * channels * 4, true);
			wave.setUint16(32, channels * 4, true);
			wave.setUint16(34, 32, true);
			wave.setUint32(36, 0x64617461);
			wave.setUint32(40, dataBytes, true);
			for (let index = 0; index < floatSamples.length; index++) wave.setFloat32(44 + index * 4, floatSamples[index]!, true);
			const { writeId, chunkSize } = await desktop.beginPlaybackArchive({ maximumBytes: archive.byteLength, playbackRate: 1, pcm: true });
			let sessionId: string | undefined;
			try {
				for (let offset = 0; offset < archive.byteLength;) {
					const end = Math.min(offset + chunkSize, archive.byteLength);
					const { nextOffset } = await desktop.writePlaybackArchive({ writeId, offset, bytes: archive.slice(offset, end) });
					if (nextOffset !== end) throw new Error('Tracktion did not retain the expected source extent.');
					offset = nextOffset;
				}
				sessionId = (await desktop.finishPlaybackArchive(writeId)).result.sessionId;
			} finally {
				if (sessionId === undefined) await desktop.abortPlaybackArchive(writeId);
			}
			const session = sessionId;
			try {
				const prepare = { kind: 'prepareHostedOutput', sessionId: session, sampleRate };
				let status = await desktop.request(prepare);
				const deadline = performance.now() + 5000;
				let started = false;
				for (;;) {
					if (status.ready) started = (await desktop.request({ kind: 'play', sessionId: session, frame: 0 })).playing === true;
					if (started || performance.now() >= deadline) break;
					await clock.delay(20);
					status = await desktop.request(prepare);
				}
				if (!started) throw new Error('The native Tracktion graph could not start.');
				let frames = 0, stalled = false, energy = 0, postStallEnergy = 0, finite = true;
				const pcm = new Float32Array(totalFrames * channels);
				const blocks = 16;
				while (frames < sampleRate * 3) {
					const pending = desktop.request({ kind: 'readHostedOutput', sessionId: session, blocks });
					if (enabled && !stalled && frames >= sampleRate) {
						const end = performance.now() + 500;
						while (performance.now() < end) { /* Stall the renderer while the peer owns the requested PCM. */ }
						stalled = true;
					}
					const packet = await pending;
					const count = packet.frames ?? 0;
					if (!count || !packet.pcm || packet.pcm.byteLength !== Math.ceil(count / 128) * 128 * 2 * 4) {
						throw new Error('The native Tracktion audio stream lost its PCM geometry.');
					}
					const samples = new Float32Array(packet.pcm);
					for (let index = 0; index < count; index++) for (let channel = 0; channel < channels; channel++) {
						const sample = samples[Math.floor(index / 128) * 256 + channel * 128 + index % 128]!;
						finite &&= Number.isFinite(sample);
						energy += sample * sample;
						if (stalled) postStallEnergy += sample * sample;
						pcm[(frames + index) * channels + channel] = sample;
					}
					frames += count;
					if (enabled) await clock.delay(count * 1000 / sampleRate);
				}
				passes.push({ frames, stalled, energy, finite, postStallEnergy, pcm });
			} finally { await desktop.request({ kind: 'close', sessionId: session }); }
		}
		const [dry, wet] = passes;
		if (!dry || !wet) throw new Error('The comparison requires dry and denoised Tracktion output.');
		const { pcm, ...result } = wet;
		let difference = 0;
		for (let index = 0; index < wet.frames * channels; index++) difference += (pcm[index]! - dry.pcm[index]!) ** 2;
		return { ...result, relativeRmsDifference: Math.sqrt(difference / dry.energy), dryEnergy: dry.energy };
	}, { ...options, projectDocument: project });
}
