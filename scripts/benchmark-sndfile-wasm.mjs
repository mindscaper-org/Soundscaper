/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build } from 'vite';
import { cases, writeCafFixture, writeFixture, writeG711Fixture } from './performance/sndfile-wasm/fixtures.mjs';

const { values } = parseArgs({ options: {
	'artifacts': { type: 'string', default: 'private/sndfile-wasm' },
	seconds: { type: 'string', default: '180' },
	runs: { type: 'string', default: '7' },
} });
const seconds = Number(values.seconds);
const runs = Number(values.runs);
if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 1800 || !Number.isSafeInteger(runs) || runs < 3 || runs > 31) {
	throw new RangeError('Set seconds to 1–1800 and runs to 3–31.');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const artifacts = resolve(root, values.artifacts);
const manifest = JSON.parse(await readFile(join(artifacts, 'manifest.json'), 'utf8'));
const temporary = await mkdtemp(join(tmpdir(), 'soundscaper-sndfile-bench-'));
let server;
let browser;
try {
	await build({ configFile: false, publicDir: false, logLevel: 'warn', build: {
		target: 'es2022', outDir: temporary, emptyOutDir: false, minify: false,
		rollupOptions: { input: join(root, 'scripts/performance/benchmark-sndfile-wasm-worker.ts'), output: { entryFileNames: 'worker.js' } },
	} });
	const files = new Map([
		['/', { body: '<!doctype html><meta charset="utf-8"><title>PCM decoder benchmark</title><input type="file">', mime: 'text/html' }],
		['/worker.js', { body: await readFile(join(temporary, 'worker.js')), mime: 'text/javascript' }],
	]);
	for (const [file, mime] of [['sndfile-codec.wasm', 'application/wasm'], ['sndfile-codec.mjs', 'text/javascript']]) {
		const body = await readFile(join(artifacts, file));
		assert.equal(body.byteLength, manifest.files[file].byteLength);
		assert.equal(createHash('sha256').update(body).digest('hex'), manifest.files[file].sha256);
		files.set(`/${file}`, { body, mime });
	}
	server = createServer((request, response) => {
		const file = files.get(request.url);
		if (!file) { response.writeHead(404).end(); return; }
		response.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'no-store' }).end(file.body);
	});
	await new Promise((resolveListen, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolveListen);
	});
	browser = await chromium.launch();
	const page = await browser.newPage();
	await page.goto(`http://127.0.0.1:${server.address().port}/`);
	const input = page.locator('input');
	console.log(JSON.stringify({ browser: browser.version(), platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model,
		seconds, warmRuns: runs, coldRuns: 5, wasm: manifest }));
	for (const [index, profile] of cases.entries()) {
		const path = join(temporary, `${index}.${profile.container}`);
		const geometry = writeFixture(path, profile, seconds);
		const { container } = profile;
		await input.setInputFiles(path);
		const validation = await page.evaluate(runDecode, { mode: 'verify', container, fresh: true });
		assert.deepEqual(validation.geometry, geometry);
		const cold = { js: [], wasm: [] };
		const warm = { js: [], wasm: [] };
		for (let run = 0; run < 5; run++) {
			for (const mode of run % 2 ? ['wasm', 'js'] : ['js', 'wasm']) {
				cold[mode].push((await page.evaluate(runDecode, { mode, container, fresh: true, firstOnly: true })).firstMs);
			}
		}
		for (const mode of ['js', 'wasm']) await page.evaluate(runDecode, { mode, container });
		for (let run = 0; run < runs; run++) {
			for (const mode of run % 2 ? ['wasm', 'js'] : ['js', 'wasm']) {
				const result = await page.evaluate(runDecode, { mode, container });
				assert.deepEqual(result.geometry, geometry);
				assert.equal(result.frames, geometry.frameCount);
				warm[mode].push(result.elapsedMs);
			}
		}
		console.log(JSON.stringify({ name: profile.name, inputBytes: (await stat(path)).size, ...geometry, validated: 'bit-identical',
			coldFirstPacketMs: { js: median(cold.js), wasm: median(cold.wasm) },
			warmTotalMs: { js: median(warm.js), wasm: median(warm.wasm) }, speedup: median(warm.js) / median(warm.wasm),
			warmRunsMs: warm }));
	}
	await input.setInputFiles(writeCafFixture(temporary));
	const caf = await page.evaluate(runDecode, { mode: 'verify', container: 'caf', fresh: true });
	assert.deepEqual(caf.geometry, { sampleRate: 44_100, channelCount: 1, frameCount: 2 });
	console.log(JSON.stringify({ name: 'CAF Float32 mono', validated: 'samples and geometry match fixture' }));
	await input.setInputFiles(writeG711Fixture(temporary));
	await assert.rejects(page.evaluate(runDecode, { mode: 'wasm', container: 'wav', fresh: true }), /as linear PCM/u);
	console.log(JSON.stringify({ name: 'G.711 A-law WAV', validated: 'compressed input declined' }));
} finally {
	await browser?.close();
	if (server?.listening) await new Promise(resolveClose => { server.close(resolveClose); });
	await rm(temporary, { recursive: true, force: true });
}

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
}

function runDecode({ mode, container, fresh = false, firstOnly = false }) {
	const file = document.querySelector('input').files[0];
	const start = performance.now();
	const workers = globalThis.sndfileBenchmarkWorkers ??= {};
	const worker = fresh ? new Worker('/worker.js', { type: 'module' })
		: workers[mode] ??= new Worker('/worker.js', { type: 'module' });
	const { port1, port2 } = new MessageChannel();
	return new Promise((resolveResult, reject) => {
		let frames = 0;
		let firstMs = null;
		const onError = event => finish(() => reject(new Error(event.message)));
		const deadline = setTimeout(() => finish(() => reject(new Error('PCM decode exceeded the benchmark deadline.'))), 120_000);
		const finish = (settle) => {
			clearTimeout(deadline);
			worker.removeEventListener('error', onError);
			port1.close();
			if (fresh) worker.terminate();
			settle();
		};
		worker.addEventListener('error', onError);
		port1.onmessage = ({ data }) => {
			if (data.type === 'pcm') {
				firstMs ??= performance.now() - start;
				frames += data.channels[0].length;
				if (firstOnly) finish(() => resolveResult({ firstMs }));
				else port1.postMessage(true);
			} else if (data.type === 'complete') {
				const elapsedMs = performance.now() - start;
				finish(() => resolveResult({ firstMs, elapsedMs, frames, geometry: data.geometry }));
			} else finish(() => reject(new Error(data.message)));
		};
		worker.postMessage({ mode, container, file, port: port2 }, [port2]);
	});
}
