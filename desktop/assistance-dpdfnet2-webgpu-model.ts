/* SPDX-License-Identifier: AGPL-3.0-only */

import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeModelBytes, encodeModelNumber, modelFields, modelText } from './assistance-onnx-model-wire.ts';
import { DPDFNET2_WEBGPU_MODEL_BYTES, SHERPA_ENHANCEMENT_ARTIFACTS } from './assistance-sherpa-enhancement-contract.ts';

const MODEL_BYTES = 10_596_848;
const ORIGINAL_DIGEST = SHERPA_ENHANCEMENT_ARTIFACTS['dpdfnet2-48khz'][0].sha256;
const LOWERED_DIGEST = '52c4466b93ff56a765a95bad6a9f428f4e84ca82ddc01ccd36b7a18a7c152bd5';
const SPLIT_LAYERS = [
	['/model/enc/df_fc_emb/df_fc_emb.0', 32, 96, 16],
	['/model/enc/erb_fc_emb/erb_fc_emb.0', 32, 80, 16],
	['/model/enc/emb_gru/linear_in/linear_in.0', 16, 64, 16],
	['/model/enc/emb_gru/linear_out/linear_out.0', 16, 16, 32],
	['/model/erb_dec/emb_gru/linear_in/linear_in.0', 16, 32, 16],
	['/model/erb_dec/emb_gru/linear_out/linear_out.0', 16, 16, 32],
	['/model/erb_dec/erb_fc_emb/erb_fc_emb.0', 32, 16, 80],
	['/model/df_dec/df_skip', 16, 32, 16],
	['/model/df_dec/df_out/df_out.0', 16, 16, 60],
] as const;

/** Lower nine Split/Gemm/Concat groups to equivalent grouped 1×1 convolution.
 * The WebGPU Split shader otherwise binds its input plus 16 or 32 outputs.
 * The reviewed Gemm weights already have Conv's [output, input] layout.
 */
export function lowerDpdfNet2WebGpuModel(bytes: Buffer): Buffer {
	if (bytes.length !== MODEL_BYTES || createHash('sha256').update(bytes).digest('hex') !== ORIGINAL_DIGEST) {
		throw new Error('The WebGPU graph requires the exact authenticated DPDFNet2 artifact.');
	}
	const model = modelFields(bytes);
	const graph = modelFields(model.find(field => field.id === 7)!.data);
	const nodes = graph.filter(field => field.id === 1).map(field => {
		const properties = modelFields(field.data);
		return { name: modelText(properties, 3)[0]!, inputs: modelText(properties, 1),
			outputs: modelText(properties, 2), type: modelText(properties, 4)[0]!, field };
	});
	const byName = new Map(nodes.map(node => [node.name, node]));
	const tensors = new Map(graph.filter(field => field.id === 5).map(field => {
		const properties = modelFields(field.data);
		return [modelText(properties, 8)[0]!, { field, data: properties.find(value => value.id === 9)?.data }];
	}));
	const retired = new Set<Buffer>();
	const replacementTensors: Buffer[] = [];
	const replacements = new Map<Buffer, readonly Buffer[]>();
	for (const [layer, groups, inputWidth, outputWidth] of SPLIT_LAYERS) {
		const split = byName.get(`${layer}/Split`)!;
		const concat = byName.get(`${layer}/Concat`)!;
		if (split?.type !== 'Split' || concat?.type !== 'Concat'
			|| split.outputs.length !== groups || concat.inputs.length !== groups) {
			throw new Error('The pinned DPDFNet2 group geometry changed.');
		}
		const weights: Buffer[] = [], biases: Buffer[] = [];
		for (let group = 0; group < groups; group += 1) {
			const gemm = byName.get(`${layer}/layers.${group}/Gemm`)!;
			if (gemm?.type !== 'Gemm' || gemm.inputs[0] !== split.outputs[group] || gemm.outputs[0] !== concat.inputs[group]) {
				throw new Error('The pinned DPDFNet2 group wiring changed.');
			}
			weights.push(consumeTensor(gemm.inputs[1]!, inputWidth * outputWidth * 4));
			biases.push(consumeTensor(gemm.inputs[2]!, outputWidth * 4));
			retired.add(gemm.field.raw);
		}
		const prefix = `${layer}/scape-webgpu`;
		const inputShape = `${prefix}/input-shape`, outputShape = `${prefix}/output-shape`;
		const weight = `${prefix}/weight`, bias = `${prefix}/bias`;
		const reshaped = `${prefix}/reshaped`, affine = `${prefix}/affine`;
		replacementTensors.push(
			shapeTensor(inputShape, [-1, groups * inputWidth, 1]),
			shapeTensor(outputShape, [-1, groups * outputWidth]),
			tensor(weight, 1, [groups * outputWidth, inputWidth, 1], Buffer.concat(weights)),
			tensor(bias, 1, [groups * outputWidth], Buffer.concat(biases)),
		);
		replacements.set(split.field.raw, [
			node(reshaped, 'Reshape', [split.inputs[0]!, inputShape], [reshaped]),
			node(affine, 'Conv', [reshaped, weight, bias], [affine], [integerAttribute('group', groups)]),
			node(`${prefix}/output`, 'Reshape', [affine, outputShape], concat.outputs),
		]);
		retired.add(concat.field.raw);
	}
	const loweredGraph = Buffer.concat([
		...graph.flatMap(({ raw }) => replacements.get(raw) ?? (retired.has(raw) ? [] : [raw])),
		...replacementTensors,
	]);
	return Buffer.concat(model.map(field => field.id === 7 ? encodeModelBytes(7, loweredGraph) : field.raw));

	function consumeTensor(name: string, byteLength: number): Buffer {
		const weight = tensors.get(name);
		if (weight?.data?.length !== byteLength || retired.has(weight.field.raw)) {
			throw new Error('The pinned DPDFNet2 group weights changed.');
		}
		retired.add(weight.field.raw);
		return weight.data;
	}
}

export async function materializeDpdfNet2WebGpuModel(source: string, destination: string): Promise<void> {
	const bytes = lowerDpdfNet2WebGpuModel(await readExactModel(source, MODEL_BYTES));
	assertLoweredModel(bytes);
	await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
}

export async function stageDpdfNet2WebGpuModel(source: string) {
	const directory = await mkdtemp(join(tmpdir(), 'scape-dpdfnet2-'));
	const path = join(directory, 'model.onnx');
	const dispose = async (): Promise<void> => rm(directory, { recursive: true, force: true, maxRetries: 3 });
	try { await materializeDpdfNet2WebGpuModel(source, path); }
	catch (error) {
		try { await dispose(); }
		catch (cleanup) { throw new AggregateError([error, cleanup], 'DPDFNet2 staging and cleanup failed.', { cause: cleanup }); }
		throw error;
	}
	return Object.freeze({ path, dispose });
}

export async function authenticateDpdfNet2WebGpuModel(path: string): Promise<void> {
	assertLoweredModel(await readExactModel(path, DPDFNET2_WEBGPU_MODEL_BYTES));
}

function assertLoweredModel(bytes: Buffer): void {
	if (bytes.length !== DPDFNET2_WEBGPU_MODEL_BYTES || createHash('sha256').update(bytes).digest('hex') !== LOWERED_DIGEST) {
		throw new Error('The derived DPDFNet2 WebGPU artifact failed authentication.');
	}
}

async function readExactModel(source: string, length: number): Promise<Buffer> {
	const metadata = await lstat(source);
	if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size !== length) {
		throw new Error('The WebGPU graph requires a regular DPDFNet2 artifact of the reviewed size.');
	}
	const input = await open(source);
	try {
		const bytes = Buffer.alloc(length);
		let offset = 0;
		while (offset < length) {
			const { bytesRead } = await input.read(bytes, offset, length - offset, offset);
			if (!bytesRead) throw new RangeError('The DPDFNet2 artifact was truncated.');
			offset += bytesRead;
		}
		return bytes;
	} finally { await input.close(); }
}

function tensor(name: string, dataType: number, dimensions: readonly number[], data: Buffer): Buffer {
	return encodeModelBytes(5, Buffer.concat([
		...dimensions.map(value => encodeModelNumber(1, value)),
		encodeModelNumber(2, dataType), encodeModelBytes(8, name), encodeModelBytes(9, data),
	]));
}

function shapeTensor(name: string, dimensions: readonly number[]): Buffer {
	const data = Buffer.alloc(dimensions.length * 8);
	dimensions.forEach((value, index) => data.writeBigInt64LE(BigInt(value), index * 8));
	return tensor(name, 7, [dimensions.length], data);
}

function node(name: string, type: string, inputs: readonly string[], outputs: readonly string[], attributes: readonly Buffer[] = []): Buffer {
	return encodeModelBytes(1, Buffer.concat([
		...inputs.map(value => encodeModelBytes(1, value)), ...outputs.map(value => encodeModelBytes(2, value)),
		encodeModelBytes(3, name), encodeModelBytes(4, type), ...attributes,
	]));
}

function integerAttribute(name: string, value: number): Buffer {
	return encodeModelBytes(5, Buffer.concat([
		encodeModelBytes(1, name), encodeModelNumber(3, value), encodeModelNumber(20, 2),
	]));
}
