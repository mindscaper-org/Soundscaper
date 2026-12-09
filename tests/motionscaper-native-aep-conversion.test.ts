/* SPDX-License-Identifier: AGPL-3.0-only */
import assert from 'node:assert/strict';
import test from 'node:test';
import { convertNativeAep } from '../src/common/editor/aep-motion-conversion.ts';
import { readNativeAep } from '../src/common/editor/aep-project-reader.ts';
import { digestBytes } from '../src/common/media/bytes.ts';
import { evaluateInterpolationCurve } from '../src/common/editor/interpolation-curve.ts';
import { nativeAepFixture, nativeAepTextFixture, aepFile, aepList, aepComposition, aepLayer, aepSolid, aepNamed, aepNumeric, aepChunk, aepBytes } from './helpers/motionscaper-aep-fixture.ts';
const titleFont = { postScriptName: 'TitleFace', asset: { kind: 'font' as const, id: 'title-font', name: 'Title face', family: 'Title', style: 'Regular',
	mimeType: 'font/ttf', byteLength: 12, sha256: 'a'.repeat(64), storageKey: `motion-sha256:${'a'.repeat(64)}` } };

function convert(bytes = nativeAepFixture(), fonts: readonly (typeof titleFont)[] = []) {
	const sha256 = digestBytes(bytes); let index = 0;
	return convertNativeAep(readNativeAep(bytes), { projectId: 'native-project', title: 'Native.aep', allocateId: () => `native-${String(++index)}`,
		source: { kind: 'attachment', id: 'original-aep', name: 'Native.aep', mimeType: 'application/vnd.adobe.aftereffects.project', sha256, storageKey: `motion-sha256:${sha256}`, byteLength: bytes.length }, media: [], fonts });
}

function importedText(bytes: Uint8Array<ArrayBuffer>) {
	const project = convert(bytes, [titleFont]);
	const layer = project.compositions[0]!.layers[0]!;
	assert.equal(layer.kind, 'text', JSON.stringify(project.nativeImport?.report));
	if (layer.kind !== 'text') throw new Error('Expected editable native text.');
	return { project, document: layer.document };
}

test('native text imports without a font selected only for its hidden final paragraph marker', () => {
	const { project, document } = importedText(nativeAepTextFixture('Title\r', [{ length: 5 }, { length: 1, font: 1 }]));
	assert.deepEqual(document.runs.map(({ text, fontAssetId }) => [text, fontAssetId]), [['Title', 'title-font']]);
	assert.equal(project.nativeImport?.report.some(({ code }) => code === 'editable-text'), true);
	const blank = importedText(nativeAepTextFixture('\r', [{ length: 1 }]));
	assert.deepEqual(blank.document.runs.map(({ text, fontAssetId }) => [text, fontAssetId]), [['', 'title-font']]);
});

test('native CRLF split between styled runs imports as one line break', () => {
	const { document } = importedText(nativeAepTextFixture('Scene\r\nTitle\r', [{ length: 6 }, { length: 7, size: 20 }]));
	assert.deepEqual(document.runs.map(({ text, fontSize }) => [text, fontSize.value]), [['Scene\n', 16], ['Title', 20]]);
	const softBreak = importedText(nativeAepTextFixture('Scene\u0003Title\r', [{ length: 12 }]));
	assert.equal(softBreak.document.runs[0]!.text, 'Scene\nTitle');
});

test('native text keeps its authored fractional font size below one', () => {
	const { document } = importedText(nativeAepTextFixture('Small\r', [{ length: 6, size: 0.75 }]));
	assert.equal(document.runs[0]!.text, 'Small');
	assert.equal(document.runs[0]!.fontSize.value, 0.75);
});

test('native text imports canonically equivalent characters from its retained original bytes', () => {
	const bytes = nativeAepTextFixture('Cafe\u0301\r', [{ length: 6 }]);
	const { project, document } = importedText(bytes);
	assert.equal(document.runs[0]!.text, 'Café');
	assert.equal(project.assets.find(({ id }) => id === project.nativeImport?.sourceAssetId)?.sha256, digestBytes(bytes));
});
test('native AEP conversion creates editable solids, independent composition IDs and authored opacity keys', () => {
	const project = convert(), comp = project.compositions[0]!, layer = comp.layers[0]!;
	assert.equal(layer.kind, 'solid'); assert.deepEqual(layer.transform.position.value, [32, 24, 0]); assert.deepEqual(layer.transform.anchor.value, [32, 24, 0]);
	assert.equal(evaluateInterpolationCurve(layer.transform.opacity.curve!, 12.5), 0.75);
	assert.deepEqual(comp.frameRate, { num: 25, den: 1 }); assert.equal(comp.durationFrames, 125);
	const nested = project.compositions[1]!.layers[0]!; if (nested.kind !== 'precomp') throw new Error('Expected precomp.');
	assert.equal(nested.compositionId, comp.id); assert.notEqual(comp.id, project.compositions[1]!.id);
	assert.equal(project.nativeImport?.sourceAssetId, 'original-aep'); assert.equal(project.assets[0]!.kind, 'attachment');
	assert.ok(project.nativeImport?.report.some(row => row.code === 'native-aep' && row.status === 'editable'));
});
test('native shape rectangles retain duplicate occurrences, group translation, linear color and stroke defaults', () => {
	const contents = [...aepNamed('ADBE Vector Shape - Rect', aepList('tdgp', aepNumeric('ADBE Vector Rect Size', [20, 10]))),
		...aepNamed('ADBE Vector Shape - Rect', aepList('tdgp', aepNumeric('ADBE Vector Rect Position', [40, 0]))),
		...aepNamed('ADBE Vector Graphic - Fill', aepList('tdgp', aepNumeric('ADBE Vector Fill Color', [255, 255, 0, 0]))),
		...aepNamed('ADBE Vector Graphic - Stroke', aepList('tdgp', []))];
	const group = aepList('tdgp', [...aepNamed('ADBE Vectors Group', aepList('tdgp', contents)), ...aepNamed('ADBE Vector Transform Group', aepList('tdgp', aepNumeric('ADBE Vector Position', [5, 7])))]);
	const root = aepNamed('ADBE Root Vectors Group', aepList('tdgp', aepNamed('ADBE Vector Group', group)));
	const project = convert(aepFile([aepList('Fold', [aepComposition(1, 'Shapes', [aepLayer(10, 0, 'Shapes', [], 0, root, 4)])])]));
	const layer = project.compositions[0]!.layers[0]!; assert.equal(layer.kind, 'shapes'); if (layer.kind !== 'shapes') return;
	assert.equal(layer.shapes.length, 2); assert.notEqual(layer.shapes[0]!.id, layer.shapes[1]!.id);
	assert.deepEqual(layer.shapes[0]!.path.value.vertices[0]!.point, [-5, 2]);
	assert.deepEqual(layer.shapes[1]!.path.value.vertices[0]!.point, [-5, -43]);
	assert.equal(layer.shapes[0]!.stroke?.width.value, 2); assert.equal(layer.shapes[0]!.fill?.kind, 'color');
});
test('native AEP refuses cyclic precompositions and duplicate layer identities without publishing a partial project', () => {
	assert.throws(() => convert(aepFile([aepList('Fold', [aepComposition(1, 'A', [aepLayer(10, 2, 'B')]), aepComposition(2, 'B', [aepLayer(20, 1, 'A')])])])), /cycle/iu);
	assert.throws(() => convert(aepFile([aepList('Fold', [aepComposition(1, 'A', [aepLayer(10, 3, 'One'), aepLayer(10, 3, 'Two')]), aepSolid()])])), /identit/iu);
});
test('native masks keep occurrence-specific modes and apply the native source rectangle default', () => {
	const masks = aepNamed('ADBE Mask Parade', aepList('tdgp', [aepChunk('mkif', aepBytes(12, view => { view.setUint8(0, 1); view.setUint32(4, 2); })),
		...aepNamed('ADBE Mask Atom', aepList('tdgp', aepNumeric('ADBE Mask Opacity', [0.5])))]));
	const layer = convert(aepFile([aepList('Fold', [aepComposition(1, 'Masks', [aepLayer(10, 3, 'Masked', [], 0, masks)]), aepSolid()])])).compositions[0]!.layers[0]!;
	assert.equal(layer.masks.length, 1); assert.equal(layer.masks[0]!.operation, 'subtract'); assert.equal(layer.masks[0]!.inverted, true);
	assert.equal(layer.masks[0]!.opacity.value, 0.5); assert.deepEqual(layer.masks[0]!.path.value.vertices.map(vertex => vertex.point), [[0, 0], [64, 0], [64, 48], [0, 48]]);
});
test('native track mattes evaluate a hidden source through an independent editable copy', () => {
	const source = aepLayer(10, 3, 'Matte'), consumer = aepLayer(20, 3, 'Consumer');
	new DataView(source.body.buffer).setUint8(12 + 39, 6);
	const target = new DataView(consumer.body.buffer); target.setUint8(12 + 107, 1); target.setUint32(12 + 160, 10);
	const layers = convert(aepFile([aepList('Fold', [aepComposition(1, 'Mattes', [source, consumer]), aepSolid()])])).compositions[0]!.layers;
	assert.equal(layers.length, 3); assert.equal(layers[0]!.enabled, false); assert.equal(layers[2]!.enabled, true);
	assert.equal(layers[1]!.matte?.layerId, layers[2]!.id); assert.notEqual(layers[1]!.matte?.layerId, layers[0]!.id);
});
test('default separated-axis records never suppress authored combined Position keys', () => {
	const x = aepNumeric('ADBE Position_0', [0]), y = aepNumeric('ADBE Position_1', [0]);
	for (const entry of [x, y]) new DataView(entry[1]!.body.buffer).setUint32(12, 3);
	const properties = [...aepNumeric('ADBE Position', [10, 20, 0], [{ time: 0, value: [10, 20, 0] }, { time: 25600, value: [30, 40, 0] }]), ...x, ...y];
	const layer = convert(aepFile([aepList('Fold', [aepComposition(1, 'Position', [aepLayer(10, 3, 'Animated', properties)]), aepSolid()])])).compositions[0]!.layers[0]!;
	assert.equal(evaluateInterpolationCurve(layer.transform.position.curves[0]!, 12.5), 20);
	assert.equal(evaluateInterpolationCurve(layer.transform.position.curves[1]!, 12.5), 30);
});
test('authored native separated Position axes replace the stale combined leader', () => {
	const properties = [...aepNumeric('ADBE Position', [999, 999, 0]), ...aepNumeric('ADBE Position_0', [10], [{ time: 0, value: [10], hold: true }, { time: 25600, value: [30] }]), ...aepNumeric('ADBE Position_1', [20])];
	const layer = convert(aepFile([aepList('Fold', [aepComposition(1, 'Separated', [aepLayer(10, 3, 'Animated', properties)]), aepSolid()])])).compositions[0]!.layers[0]!;
	assert.deepEqual(layer.transform.position.value, [10, 20, 0]); assert.equal(evaluateInterpolationCurve(layer.transform.position.curves[0]!, 12.5), 10);
});
test('authored constant Time Remapping freezes source time rather than reverting to source playback', () => {
	const remap = aepNumeric('ADBE Time Remapping', [2]);
	const project = convert(aepFile([aepList('Fold', [aepComposition(1, 'Time', [aepLayer(10, 2, 'Frozen', [], 0, remap)]), aepComposition(2, 'Nested', [])])]));
	assert.equal(project.compositions[0]!.layers[0]!.timeRemap?.value, 2); assert.equal(project.compositions[0]!.layers[0]!.timeRemap?.curve, null);
});

test('native AEP keeps planar rotation renderable and reports ignored X and Y axes', () => {
	const rotations = [...aepNumeric('ADBE Rotate X', [30]), ...aepNumeric('ADBE Rotate Y', [45]), ...aepNumeric('ADBE Rotate Z', [60])];
	const planar = aepLayer(10, 3, 'Planar', rotations);
	const spatial = aepLayer(20, 3, 'Three dimensional', rotations);
	new DataView(spatial.body.buffer).setUint8(12 + 38, 4);
	const project = convert(aepFile([aepList('Fold', [aepComposition(1, 'Rotations', [planar, spatial]), aepSolid()])]));
	const [flat, depth] = project.compositions[0]!.layers;
	assert.deepEqual(flat?.transform.rotation.value, [0, 0, 60]);
	assert.deepEqual(depth?.transform.rotation.value, [30, 45, 60]);
	assert.deepEqual(project.nativeImport?.report.filter(row => row.code === 'planar-rotation').map(row => row.scopeId), ['item-1-layer-10']);
});

test('native AEP review discloses Solo being flattened into layer visibility', () => {
	const solo = aepLayer(10, 3, 'Soloed');
	const enabled = aepLayer(20, 3, 'Also enabled');
	const disabled = aepLayer(30, 3, 'Disabled');
	new DataView(solo.body.buffer).setUint8(12 + 38, 8);
	new DataView(disabled.body.buffer).setUint8(12 + 39, 6);
	const project = convert(aepFile([aepList('Fold', [aepComposition(1, 'Master picture', [solo, enabled, disabled]), aepSolid()])]));
	assert.deepEqual(project.compositions[0]!.layers.map(layer => layer.enabled), [true, false, false]);
	const receipt = project.nativeImport?.report.find(row => row.code === 'solo-flattened');
	assert.equal(receipt?.scopeId, 'item-1');
	assert.match(receipt?.message ?? '', /Master picture.*Solo.*visibility/u);
	assert.match(receipt?.message ?? '', /previously enabled layer.*Also enabled/u);
	assert.doesNotMatch(receipt?.message ?? '', /Disabled/u);
});
