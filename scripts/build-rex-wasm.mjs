#!/usr/bin/env node
/* SPDX-License-Identifier: AGPL-3.0-only */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const base = 'src/common/editor/rex';
const target = join(root, base, 'rex.wasm');
const manifest = JSON.parse(await readFile(join(root, base, 'source-manifest.json'), 'utf8'));
const mode = process.argv[2] ?? '--build';
if (process.argv.length > 3 || !['--build', '--audit', '--check'].includes(mode)) throw new Error('Use --build, --audit, or --check.');
const sources = new Map();
for (const { path, sha256 } of manifest.sources) {
	const bytes = await readFile(join(root, path));
	if (digest(bytes) !== sha256) throw new Error(`REX source hash mismatch for ${path}.`);
	sources.set(basename(path), bytes);
}
if (mode === '--audit') {
	await audit(await readFile(target));
} else {
	const scratch = await mkdtemp(join(tmpdir(), 'scape-rex-'));
	try {
		const upstream = sources.get('velociloops.cpp').toString('utf8');
		const originalRate = 'const long double value = (long double)sign * (long double)mant * std::ldexp((long double)1.0, exp - 63);';
		// The Emscripten 3.1.64 libc lacks scalbnl. Admitted AIFF rates are ordinary integer rates.
		if (upstream.split(originalRate).length !== 2) throw new Error('Unexpected upstream AIFF rate conversion.');
		// Keep the read-only parser/decoder translation unit and omit the authoring API and its FFT.
		const readOnlyEnd = '\nint32_t storageBitDepth(int32_t bitDepth)';
		const sections = upstream.split(readOnlyEnd);
		if (sections.length !== 2) throw new Error('Unexpected upstream decoder boundary.');
		sources.set('velociloops.cpp', sections[0]
			.replace('#include "fft8g.h"', '')
			.replace(originalRate, 'const double value = std::ldexp((double)sign * (double)mant, exp - 63);') + '\n} // anonymous namespace\n');
		for (const [file, bytes] of sources) await writeFile(join(scratch, file), bytes);
		execFileSync('docker', ['run', '--rm', '--network', 'none', '--memory', '3g', '--cpus', '3',
			'--user', `${process.getuid()}:${process.getgid()}`, '-v', `${scratch}:/build`, '-w', '/build',
			'-e', 'TZ=UTC', '-e', 'LC_ALL=C', '-e', `SOURCE_DATE_EPOCH=${manifest.toolchain.sourceDateEpoch}`,
			manifest.toolchain.image, 'em++', '-std=c++17', '-O2', '-I.', '--no-entry',
			'-sSTANDALONE_WASM=1', '-sFILESYSTEM=0', '-sMALLOC=emmalloc', '-sALLOW_MEMORY_GROWTH=1',
			'-sINITIAL_MEMORY=16777216', '-sMAXIMUM_MEMORY=201326592', '-sSTACK_SIZE=524288',
			`-sEXPORTED_FUNCTIONS=${manifest.exports.map(name => `_${name}`).join(',')}`,
			'rex_bridge.cpp', '-Wl,--strip-all,--gc-sections', '-o', 'rex.wasm'], { stdio: 'inherit' });
		const bytes = await readFile(join(scratch, 'rex.wasm'));
		await audit(bytes);
		if (mode === '--build') await writeFile(target, bytes);
	} finally { await rm(scratch, { recursive: true, force: true }); }
}

async function audit(bytes) {
	const hash = digest(bytes);
	if (bytes.length !== manifest.wasm.byteLength || hash !== manifest.wasm.sha256) {
		throw new Error(`Unexpected REX payload. Received ${bytes.length} bytes, SHA-256 ${hash}.`);
	}
	const module = await WebAssembly.compile(bytes);
	const imports = WebAssembly.Module.imports(module).map(({ module, name, kind }) => `${module}.${name}:${kind}`).sort();
	const exports = WebAssembly.Module.exports(module).map(({ name, kind }) => `${name}:${kind}`).sort();
	const expected = [...manifest.exports, '_initialize', 'emscripten_stack_get_current', '_emscripten_stack_restore']
		.map(name => `${name}:function`).concat('memory:memory', '__indirect_function_table:table').sort();
	if (JSON.stringify(imports) !== JSON.stringify(manifest.imports) || JSON.stringify(exports) !== JSON.stringify(expected)) {
		throw new Error(`Unexpected REX WebAssembly ABI ${JSON.stringify({ imports, exports })}.`);
	}
	console.log(`REX decoder verified (${bytes.length} bytes, ${hash}).`);
}

function digest(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
