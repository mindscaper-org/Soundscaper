/* SPDX-License-Identifier: AGPL-3.0-only */

export const MAX_ALAC_PACKETS = 1_000_000;

export interface AlacConfiguration {
	readonly cookie: Uint8Array<ArrayBuffer>;
	readonly channelLayout?: Uint8Array<ArrayBuffer>;
	readonly sampleRate: number;
	readonly channelCount: number;
	readonly packetFrames: number;
	readonly bitDepth: number;
}

export interface AlacPacketRange { readonly start: number; readonly end: number }

export interface AlacPackets {
	readonly configuration: AlacConfiguration;
	readonly frameCount: number;
	readonly packetSizes: Uint32Array;
	readonly ranges: readonly AlacPacketRange[];
}

export function alacConfiguration(cookie: Uint8Array<ArrayBuffer>, channelLayout?: Uint8Array<ArrayBuffer>): AlacConfiguration {
	if (cookie.length !== 24) invalidAlac();
	const view = dataView(cookie);
	const packetFrames = view.getUint32(0), bitDepth = view.getUint8(5);
	const channelCount = view.getUint8(9), sampleRate = view.getUint32(20);
	if (packetFrames < 1 || packetFrames > 65536 || view.getUint8(4) !== 0 || ![16, 20, 24, 32].includes(bitDepth)
		|| channelCount < 1 || channelCount > 8 || sampleRate < 1 || sampleRate > 384_000) invalidAlac();
	if (channelLayout) {
		const layout = dataView(channelLayout);
		if (channelLayout.length < 24 || layout.getUint32(0) !== channelLayout.length || layout.getUint32(4) !== 0x6368616e
			|| layout.getUint32(8) !== 0 || layout.getUint32(20) > 8 || layout.getUint32(20) * 20 + 24 !== channelLayout.length) invalidAlac();
	}
	return { cookie, channelLayout, packetFrames, bitDepth, channelCount, sampleRate };
}

export function validateAlacPacketSize(size: number, configuration: AlacConfiguration): void {
	const maximumSize = configuration.packetFrames * configuration.channelCount * Math.ceil(configuration.bitDepth / 8) + 64;
	if (size < 1 || size > maximumSize) invalidAlac();
}

export function alacLastPacketFrames(frameCount: number, packetCount: number, packetFrames: number): number {
	const finalFrames = frameCount - (packetCount - 1) * packetFrames;
	if (packetCount < 1 || packetCount > MAX_ALAC_PACKETS || !Number.isSafeInteger(finalFrames)
		|| finalFrames < 1 || finalFrames > packetFrames) invalidAlac();
	return finalFrames;
}

export function dataView(bytes: Uint8Array): DataView { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }

export function invalidAlac(): never { throw new RangeError('The Apple Lossless container has unsupported or invalid packet geometry.'); }
