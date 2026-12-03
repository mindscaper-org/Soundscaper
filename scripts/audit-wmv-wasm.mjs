/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { WMV_PAYLOAD_BYTES, WMV_PAYLOAD_SHA256 } from '../src/common/editor/wmv/wmv-payload-evidence.ts';
import { readWmvPayload, readWmvSourceManifest } from './lib/wmv-source.mjs';

const root = resolve(import.meta.dirname, '..');
const { manifest } = await readWmvSourceManifest(root);
const bytes = await readWmvPayload(root, manifest);
assert.equal(bytes.byteLength, WMV_PAYLOAD_BYTES);
assert.equal(manifest.wasm.sha256, WMV_PAYLOAD_SHA256);
assert.deepEqual(manifest.configureArguments.filter(argument => argument.startsWith('--enable-')),
	[
		'--enable-cross-compile', '--enable-libvpx',
		'--enable-encoder=wmv1,wmv2,wmav2,libvpx_vp9,opus,h261,h263,h263p,flv,mpeg1video,mpeg2video,mjpeg,dvvideo,jpeg2000,rv10,rv20,mpeg4,aac,mp2,pcm_s16le',
		'--enable-decoder=wmv1,wmv2,wmav1,wmav2,wmapro,wmalossless,h261,h263,h263p,flv,mpeg1video,mpeg2video,mjpeg,dvvideo,jpeg2000,rv10,rv20,rv30,rv40,mpeg4,mp1,mp2,mp3,ac3,eac3,aac,pcm_s16le,pcm_s16be,pcm_u8,pcm_mulaw,pcm_alaw,adpcm_swf',
		'--enable-muxer=asf,webm,h261,h263,avi,flv,mpeg1system,mpeg2vob,dv,mov,mp4,rm',
		'--enable-demuxer=asf,h261,h263,mpegvideo,mpegps,avi,flv,dv,mov,rm,m4v,mjpeg,matroska,mxf',
		'--enable-parser=h261,h263,mpegvideo,mpeg4video,mjpeg,jpeg2000,mpegaudio,aac,ac3,rv34',
		'--enable-filter=yadif',
	]);
assert.ok(['--disable-network', '--disable-programs', '--disable-everything']
	.every(argument => manifest.configureArguments.includes(argument)));
const module = await WebAssembly.compile(bytes);
assert.deepEqual(WebAssembly.Module.imports(module).map(({ kind, module: namespace, name }) => `${kind}:${namespace}.${name}`).sort(),
	manifest.wasm.imports);
assert.deepEqual(WebAssembly.Module.exports(module).map(({ name }) => name).sort(), [...manifest.wasm.exports].sort());
process.stdout.write(`Verified ${bytes.byteLength} exact WMV WASM bytes and corresponding-source inputs.\n`);
