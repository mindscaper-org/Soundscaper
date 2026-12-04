/* SPDX-License-Identifier: AGPL-3.0-only */
import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';
import { dirname, join, resolve, win32 } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { planMsiPayload } from './desktop-msi-payload.ts';

const executeFile = promisify(execFile);
const MAXIMUM_CABINET_BYTES = 8 * 1024 ** 3;
/** @type {import('node:child_process').ExecFileOptionsWithStringEncoding} */
const OPTIONS = { timeout: 5 * 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8' };

/**
 * Extract embedded cabinets and rebuild the exact File/Component/Directory table layout.
 * @param {{artifact: string, extractedRoot: string, sevenZip: string, productId: string}} input
 * @param {{execute?: (command: string, args: string[], options: import('node:child_process').ExecFileOptionsWithStringEncoding) => Promise<{stdout: string, stderr: string}>, platform?: NodeJS.Platform, extractStream?: typeof extractMsiStream}} dependencies
 */
export async function extractMsiApplication({ artifact, extractedRoot, sevenZip, productId }, dependencies = {}) {
	const execute = dependencies.execute ?? executeFile;
	const platform = dependencies.platform ?? process.platform;
	const cabinets = `${extractedRoot}-cabinets`;
	const rawRoot = `${extractedRoot}-cabinet-files`;
	const metadata = await readMsiProjection({ artifact, cabinets, platform, execute });
	const plan = planMsiPayload(metadata, productId === 'soundscaper' ? 'Soundscaper' : productId === 'framescaper' ? 'Framescaper' : '');
	if (platform === 'linux') {
		const extractStream = dependencies.extractStream ?? extractMsiStream;
		await mkdir(cabinets);
		let remaining = MAXIMUM_CABINET_BYTES;
		for (const [index, { cabinet }] of metadata.cabinets.entries()) {
			remaining -= await extractStream(artifact, cabinet.slice(1), join(cabinets, `cab-${index}.cab`), remaining);
		}
	}
	const entries = new Map();
	for (let index = 0; index < plan.cabinetCount; index++) {
		const cabinet = join(cabinets, `cab-${index}.cab`), output = join(rawRoot, String(index));
		// Listing before extraction rejects directory/traversal names and duplicate cabinet identities.
		const listing = await execute(sevenZip, ['l', '-slt', '-ba', cabinet], OPTIONS);
		const names = [...listing.stdout.matchAll(/^Path = (.+)\r?$/gmu)].map(match => match[1].trim());
		const inventory = new Set(names);
		if (!names.length || names.some(name => !/^[A-Za-z0-9_.-]+$/u.test(name) || name === '.' || name === '..')
			|| inventory.size !== names.length) throw new Error('Invalid MSI cabinet file inventory.');
		await execute(sevenZip, ['x', '-y', '-bd', `-o${output}`, cabinet], OPTIONS);
		for (const entry of await readdir(output, { withFileTypes: true })) {
			if (!entry.isFile() || entry.isSymbolicLink() || entries.has(entry.name) || !inventory.has(entry.name)) throw new Error('Unexpected MSI cabinet payload.');
			entries.set(entry.name, join(output, entry.name));
		}
		if (names.some(name => !entries.has(name))) throw new Error('MSI cabinet extraction omitted a file.');
	}
	if (entries.size !== plan.files.length) throw new Error('MSI cabinets do not match their File table.');
	for (const file of plan.files) {
		const source = entries.get(file.id);
		if (!source || (await lstat(source)).size !== file.size) throw new Error('MSI file identity or size mismatch.');
		const destination = resolve(extractedRoot, file.path);
		await mkdir(dirname(destination), { recursive: true });
		await copyFile(source, destination);
	}
	return extractedRoot;
}

async function readMsiProjection({ artifact, cabinets, platform, execute }) {
	if (platform === 'win32') {
		const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
		const { stdout } = await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
			fileURLToPath(new URL('../read-windows-msi-payload.ps1', import.meta.url)), '-Artifact', artifact, '-CabinetDirectory', cabinets], OPTIONS);
		return JSON.parse(stdout.replace(/^\uFEFF/u, '').trim());
	}
	if (platform !== 'linux') throw new Error('Read-only MSI extraction requires Windows Installer or Linux msitools.');
	const readTable = async (table, fields) => {
		const { stdout } = await execute('msiinfo', ['export', artifact, table], OPTIONS);
		return projectMsiTable(stdout, table, fields);
	};
	const { stdout } = await execute('msiinfo', ['tables', artifact], OPTIONS);
	const actions = stdout.split(/\r?\n/u).find(name => /^CustomAction$/iu.test(name));
	if (actions && (await readTable(actions, { name: 'Action' })).length > 0) {
		throw new Error('Managed MSI packages must not contain custom actions.');
	}
	return {
		files: await readTable('File', { id: 'File', component: 'Component_', name: 'FileName', size: 'FileSize' }),
		directories: await readTable('Directory', { id: 'Directory', parent: 'Directory_Parent', name: 'DefaultDir' }),
		components: await readTable('Component', { id: 'Component', directory: 'Directory_' }),
		cabinets: await readTable('Media', { cabinet: 'Cabinet' }),
	};
}

function projectMsiTable(stdout, table, fields) {
	const [header, types, key, ...lines] = stdout.replace(/\r?\n$/u, '').split(/\r?\n/u);
	const columns = header.split('\t');
	const selected = Object.entries(fields).map(([field, column]) => [field, columns.indexOf(column)]);
	if (key?.split('\t')[0] !== table || types?.split('\t').length !== columns.length
		|| new Set(columns).size !== columns.length || selected.some(([, index]) => index === -1) || lines.length > 100_000) {
		throw new Error(`Invalid MSI ${table} table header or row count.`);
	}
	return lines.map(line => {
		const cells = line.split('\t');
		if (cells.length !== columns.length) throw new Error(`Invalid MSI ${table} table row.`);
		return Object.fromEntries(selected.map(([field, index]) => [field, cells[index]]));
	});
}

/** @param {string} artifact @param {string} name @param {string} destination @param {number} maximumBytes */
async function extractMsiStream(artifact, name, destination, maximumBytes) {
	const child = spawn('msiinfo', ['extract', artifact, name], { stdio: ['ignore', 'pipe', 'inherit'], timeout: OPTIONS.timeout });
	const closed = new Promise((resolve, reject) => {
		child.once('error', reject);
		child.once('close', (code, signal) => {
			if (code === 0) resolve();
			else reject(new Error(`MSI cabinet extraction failed for ${name} (${signal ?? code}).`));
		});
	});
	let bytes = 0;
	const writing = pipeline(child.stdout, async function* (chunks) {
		for await (const chunk of chunks) {
			bytes += chunk.length;
			if (bytes > maximumBytes) throw new Error('MSI cabinets exceed their size limit.');
			yield chunk;
		}
	}, createWriteStream(destination, { flags: 'wx' }));
	try {
		await Promise.all([closed, writing]);
	} catch (error) {
		child.kill();
		await Promise.allSettled([closed, writing]);
		throw error;
	}
	return bytes;
}
