import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import rehypeVerdictTables from '../src/plugins/rehype-verdict-tables.mjs';
import rehypeComparisonDetails from '../src/plugins/rehype-comparison-details.mjs';
import rehypeComparisonLayout from '../src/plugins/rehype-comparison-layout.mjs';

const COMPARISON_PAGE = 'handbook/src/content/docs/start/how-soundscaper-compares.md';
// Generated from the repository by `scripts/docs-reference.mjs`, and the reason
// the transform cannot read its opt-in out of the shape of the cells.
const PLATFORMS_PAGE = 'handbook/src/content/docs/reference/generated/platforms.md';

const text = (value) => ({ type: 'text', value });
const textOf = (node) => node.type === 'text' ? node.value : (node.children ?? []).map(textOf).join('');
const element = (tagName, children) => ({ type: 'element', tagName, properties: {}, children });
const row = (cells) => element('tr', cells.map((cell) => element('td', Array.isArray(cell) ? cell : [text(cell)])));

const table = (rows) => element('table', [element('tbody', rows.map(row))]);

// The transform reads the source path of the page it was handed, so every tree
// is transformed as if it came from one: the comparison page unless said
// otherwise.
const transform = (tree, page = COMPARISON_PAGE) => {
	rehypeVerdictTables()(tree, { path: page });
	rehypeComparisonDetails()(tree);
	return tree;
};

const classesOf = (node) => node.properties?.className ?? [];

const cellsOf = (tree) => tree.children[0].children.flatMap((tr) => tr.children);

const noteOf = (cell) => {
	assert.equal(cell.children.length, 1);
	const [note] = cell.children;
	assert.equal(note.tagName, 'comparison-note');
	assert.equal(note.children.length, 2);
	const [trigger, tooltip] = note.children;
	assert.equal(trigger.tagName, 'button');
	assert.equal(trigger.children.length, 1);
	assert.equal(tooltip.properties.role, 'tooltip');
	return { badge: trigger.children[0], trigger, tooltip };
};

/** The body rows of every Markdown table in a page, header and rule dropped. */
const tablesIn = (source) => {
	const tables = [];
	let current = null;
	for (const line of source.split('\n')) {
		if (!line.trimStart().startsWith('|')) {
			current = null;
			continue;
		}
		const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
		if (current === null) {
			current = [];
			tables.push(current);
			continue;
		}
		if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) continue;
		current.push(cells);
	}
	return tables;
};

const VERDICT_WORDS = new Set(['Yes', 'Partial', 'No']);

/** The shape the transform used to take as the whole opt-in, on its own. */
const readsAsVerdicts = (rows) =>
	rows.length > 0 && rows.every((cells) => cells.length > 1 && cells.slice(1).every((cell) => VERDICT_WORDS.has(cell)));

/**
 * The colouring is what a reader scans instead of reading the cell, so the
 * cases that matter are the two ends: a table where every comparison cell is a
 * verdict earns the classes, and one where any of them is prose keeps none.
 */
test('legacy comparison words render as accessible symbols with their original details', () => {
	const tree = transform(table([
		['Native project format', 'Yes — a lossless portable archive', 'Partial — one project tempo', 'No'],
	]));

	const [capability, yes, partial, no] = cellsOf(tree);
	assert.deepEqual(classesOf(capability), []);
	assert.deepEqual(classesOf(yes), ['verdict-cell', 'verdict-cell--yes']);
	assert.deepEqual(classesOf(partial), ['verdict-cell', 'verdict-cell--partial']);
	assert.deepEqual(classesOf(no), ['verdict-cell', 'verdict-cell--no']);
	assert.deepEqual(classesOf(tree), ['verdict-table']);

	const { badge, tooltip } = noteOf(yes);
	assert.equal(badge.tagName, 'span');
	assert.deepEqual(classesOf(badge), ['verdict', 'verdict--yes']);
	assert.deepEqual(badge.children, [text('+')]);
	assert.equal(badge.properties.role, 'img');
	assert.equal(badge.properties.ariaLabel, 'Supported');
	assert.equal(textOf(tooltip), 'a lossless portable archive');
	// A bare verdict is the badge and nothing else: no separator is left behind.
	assert.equal(no.children.length, 1);
	assert.deepEqual(no.children[0].children, [text('/')]);
	assert.equal(no.children[0].properties.ariaLabel, 'Unavailable');
	const limited = noteOf(partial);
	assert.deepEqual(limited.badge.children, [text('~')]);
	assert.equal(limited.badge.properties.ariaLabel, 'Limited');
	assert.equal(textOf(limited.tooltip), 'one project tempo');
});

test('symbol sources decorate every product column and expose each meaning without colour', () => {
	const tree = transform(table([
		['Local processing', '/ — unavailable in the browser', '+ — optional model install', '~ — limited engines', '+'],
	]));

	assert.deepEqual(classesOf(tree), ['verdict-table']);
	const [label, ...products] = cellsOf(tree);
	assert.deepEqual(classesOf(label), []);
	for (const [index, state] of ['no', 'yes', 'partial', 'yes'].entries()) {
		assert.deepEqual(classesOf(products[index]), ['verdict-cell', `verdict-cell--${state}`]);
	}
	assert.equal(products[3].children.length, 1);
	const notes = products.slice(0, 3).map(noteOf);
	const badges = [...notes.map(({ badge }) => badge), products[3].children[0]];
	for (const [index, [symbol, meaning]] of [['/', 'Unavailable'], ['+', 'Supported'], ['~', 'Limited'], ['+', 'Supported']].entries()) {
		const badge = badges[index];
		assert.deepEqual(badge.children, [text(symbol)]);
		assert.equal(badge.properties.role, 'img');
		assert.equal(badge.properties.ariaLabel, meaning);
	}
	assert.deepEqual(notes.map(({ tooltip }) => textOf(tooltip)), ['unavailable in the browser', 'optional model install', 'limited engines']);
});

test('unverified capabilities have a distinct accessible verdict', () => {
	const tree = transform(table([['Capability', '? — :: The documentation does not specify a track limit.']]));
	const [, cell] = cellsOf(tree);
	assert.deepEqual(classesOf(cell), ['verdict-cell', 'verdict-cell--unknown']);
	const { badge, tooltip } = noteOf(cell);
	assert.deepEqual(badge.children, [text('?')]);
	assert.equal(badge.properties.ariaLabel, 'Not verified');
	assert.equal(textOf(tooltip), 'The documentation does not specify a track limit.');
});

test('a translated file format matrix gets the same verdicts and tooltips', () => {
	const legacy = table([['Funktion', '+']]);
	const heading = element('h2', [text('Dateiformate')]);
	heading.properties.id = 'file-format-support';
	const formats = table([['HE-AAC v1 (M4A)', '~ — Import :: Benötigt einen Browserdecoder.']]);
	const nextSection = element('h2', [text('Export')]);
	const delivery = table([['Warteschlange', '+']]);
	transform({ type: 'root', children: [legacy, heading, formats, nextSection, delivery] },
		'handbook/src/content/docs/de/start/how-soundscaper-compares.md');

	assert.deepEqual(classesOf(legacy), []);
	assert.deepEqual(classesOf(formats), ['verdict-table']);
	assert.equal(cellsOf(formats)[1].children[0].tagName, 'comparison-note');
	assert.deepEqual(classesOf(delivery), []);
});

test('comparison details preserve inline markup and give each tooltip a unique description link', () => {
	const extension = element('code', [text('.sscape')]);
	const source = element('a', [text('Format guide')]);
	source.properties.href = '/reference/project-formats/';
	const tree = transform(table([
		['Native project', [text('+ — '), extension, text(' :: Media is bundled. '), source], '/ — :: Requires an external plug-in.'],
	]));
	const [, project, external] = cellsOf(tree);
	const { badge, trigger, tooltip } = noteOf(project);
	assert.deepEqual(badge.children, [text('+')]);
	assert.equal(tooltip.properties.popover, 'auto');
	assert.equal(trigger.properties.ariaDescribedBy, tooltip.properties.id);
	assert.equal(trigger.properties.popoverTarget, tooltip.properties.id);
	assert.equal(textOf(tooltip), '.sscape. Media is bundled. Format guide');
	assert.deepEqual(tooltip.children.filter((node) => node.type === 'element'), [extension, source]);
	const externalNote = noteOf(external);
	assert.notEqual(externalNote.tooltip.properties.id, tooltip.properties.id);
	assert.equal(externalNote.trigger.properties.ariaDescribedBy, externalNote.tooltip.properties.id);
	assert.deepEqual(externalNote.badge.children, [text('/')]);
});

test('detail syntax in an ordinary table is left alone', () => {
	const tree = table([['Term', 'Value :: explanation']]);
	rehypeComparisonDetails()(tree);
	assert.deepEqual(cellsOf(tree)[1].children, [text('Value :: explanation')]);
});

test('comparison layout moves keyboard scrolling to a named region and preserves ordinary tables', () => {
	const comparison = transform(table([['Feature', '+']]));
	comparison.properties.tabIndex = 0;
	const ordinary = table([['Format', 'WAV']]);
	ordinary.properties.tabIndex = 0;
	const tree = { type: 'root', children: [element('h2', [text('Export and delivery')]), comparison, ordinary] };
	rehypeComparisonLayout()(tree);
	const region = tree.children[1];
	assert.equal(region.tagName, 'div');
	assert.equal(region.properties.role, 'region');
	assert.equal(region.properties.ariaLabel, 'Export and delivery');
	assert.equal(region.properties.tabIndex, 0);
	assert.equal(region.children[0], comparison);
	assert.equal(comparison.properties.tabIndex, undefined);
	assert.equal(tree.children[2], ordinary);
	assert.equal(ordinary.properties.tabIndex, 0);
	rehypeComparisonLayout()(tree);
	assert.equal(tree.children[1], region);
	assert.equal(region.children[0], comparison);
});

test('comparison groups span related products and retain accessible column and row headers', () => {
	const products = ['Recorder Web', 'Recorder Desktop', 'Mixer 2', 'Composer Suite', 'Performer 3'];
	const header = element('tr', ['Capability', ...products].map((name) => element('th', [text(name)])));
	const comparison = element('table', [element('thead', [header]), element('tbody', [row(['Feature', '+', '+', '/', '~', '+'])])]);
	comparison.properties.className = ['verdict-table'];
	const tree = { type: 'root', children: [comparison] };
	const layout = rehypeComparisonLayout({ groups: [
		{ label: 'Recording', families: [['Recorder Web', 'Recorder Desktop'], ['Mixer']] },
		{ label: 'Composition', families: [['Composer', 'Performer']] },
	] });
	layout(tree);
	const grouped = tree.children[0].children[0];
	const head = grouped.children.find((child) => child.tagName === 'thead');
	const [categories, columns] = head.children;
	assert.equal(categories.children[0].properties.rowSpan, 2);
	assert.equal(categories.children[0].properties.scope, 'col');
	assert.deepEqual(categories.children.slice(1).map((cell) => [textOf(cell), cell.properties.colSpan, cell.properties.scope]), [
		['Recording', 3, 'colgroup'], ['Composition', 2, 'colgroup'],
	]);
	assert.deepEqual(columns.children.map(textOf), products);
	const labels = columns.children.map((cell) => cell.children[0]);
	assert.ok(labels.every((label) => label.tagName === 'span' && classesOf(label).includes('comparison-product-label')));
	assert.deepEqual(labels.map((label) => label.properties.title), products);
	assert.ok(columns.children.every((cell) => cell.properties.scope === 'col'));
	assert.ok(classesOf(columns.children[0]).includes('comparison-family-related'));
	assert.ok(classesOf(columns.children[1]).includes('comparison-family-related'));
	assert.ok(classesOf(columns.children[2]).includes('comparison-family-start'));
	assert.ok(classesOf(columns.children[3]).includes('comparison-category-start'));
	const feature = grouped.children.find((child) => child.tagName === 'tbody').children[0].children[0];
	assert.equal(feature.tagName, 'th');
	assert.equal(feature.properties.scope, 'row');
	assert.ok(classesOf(feature).includes('comparison-feature-heading'));
	assert.match(grouped.properties.style, /--comparison-product-count: 5/u);
	layout(tree);
	assert.equal(head.children.length, 2);
});

test('comparison grouping rejects headers that no longer match its layout configuration', () => {
	const comparison = element('table', [element('thead', [element('tr', [
		element('th', [text('Capability')]), element('th', [text('Unexpected product')]),
	])])]);
	comparison.properties.className = ['verdict-table'];
	const layout = rehypeComparisonLayout({ groups: [{ label: 'Focus', families: [['Expected product']] }] });
	assert.throws(() => layout({ type: 'root', children: [comparison] }), /headers do not match/u);
});

test('a localized comparison can keep an earlier set of product columns', () => {
	const header = element('tr', ['Format', 'Recorder 1.0', 'Composer 2.0'].map((name) => element('th', [text(name)])));
	const comparison = element('table', [element('thead', [header]), element('tbody', [row(['WAV', '+', '+'])])]);
	comparison.properties.className = ['verdict-table'];
	const tree = { type: 'root', children: [comparison] };
	const layout = rehypeComparisonLayout({ groups: [
		{ label: 'Recording', families: [['Recorder']] },
		{ label: 'Composition', families: [['Composer', 'Performer'], ['Sequencer']] },
		{ label: 'Delivery', families: [['Encoder']] },
	] });
	assert.throws(() => layout(tree, { path: COMPARISON_PAGE }), /headers do not match/u);
	layout(tree, { path: 'handbook/src/content/docs/en-gb/start/how-soundscaper-compares.md' });
	const grouped = tree.children[0].children[0];
	const head = grouped.children.find((child) => child.tagName === 'thead');
	const [categories, columns] = head.children;
	assert.deepEqual(categories.children.slice(1).map((cell) => [textOf(cell), cell.properties.colSpan]), [
		['Recording', 1], ['Composition', 1],
	]);
	assert.deepEqual(columns.children.map(textOf), ['Recorder 1.0', 'Composer 2.0']);
	assert.match(grouped.properties.style, /--comparison-product-count: 2/u);
});

test('a verdict whose detail opens with markup retains that markup in its tooltip', () => {
	const tree = transform(table([
		['Native project format', [text('+ — '), element('code', [text('.sscape')]), text(', a portable archive')]],
	]));

	const [, cell] = cellsOf(tree);
	const { badge, tooltip } = noteOf(cell);
	assert.equal(textOf(badge), '+');
	assert.equal(textOf(tooltip), '.sscape, a portable archive');
	assert.deepEqual(tooltip.children.find((node) => node.tagName === 'code'), element('code', [text('.sscape')]));
});

test('a symbol at the start of prose does not claim a whole table as a comparison', () => {
	for (const prose of ['/home/user', '+20 dB', '~ approximate']) {
		const tree = transform(table([['Path or value', '+', prose]]));
		assert.deepEqual(classesOf(tree), []);
		for (const cell of cellsOf(tree)) assert.deepEqual(classesOf(cell), []);
	}
});

test('one prose cell leaves the whole table uncoloured', () => {
	const tree = transform(table([
		['Audacity label text', 'Yes', 'Yes'],
		// The generated inventories put Yes/No columns beside prose ones, where a
		// red No would read as a fault rather than as a fact.
		['`.liscape`', 'No shipping product', 'Every product'],
	]));

	assert.deepEqual(classesOf(tree), []);
	for (const cell of cellsOf(tree)) assert.deepEqual(classesOf(cell), []);
});

test('the first column is read as the row label, never as a verdict', () => {
	const tree = transform(table([['No', 'Yes']]));

	const [label, verdict] = cellsOf(tree);
	assert.deepEqual(classesOf(label), []);
	assert.deepEqual(label.children, [text('No')]);
	assert.deepEqual(classesOf(verdict), ['verdict-cell', 'verdict-cell--yes']);
});

/**
 * The comparison page is the reason the transform exists, and asking for the
 * colouring does not by itself earn it: a row added later with a cell that
 * qualifies its verdict in prose would silently turn the colouring off for that
 * whole table, so the committed page is checked against the same shape rule the
 * transform applies on top of the opt-in.
 */
test('every comparison table on the committed page still qualifies', async () => {
	const tables = tablesIn(await readFile(COMPARISON_PAGE, 'utf8'));

	assert.ok(tables.length > 0, 'expected comparison tables on the committed page');
	for (const rows of tables) {
		const tree = transform(table(rows));
		assert.deepEqual(classesOf(tree), ['verdict-table'], `uncoloured table starting with row: ${rows[0]?.join(' | ')}`);
		for (const [capability, ...products] of rows) {
			for (const product of products) {
				const label = product.split(' :: ', 1)[0].replace(/^[+~/?](?: —)?/u, '');
				const words = label.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word));
				assert.ok(words.length <= 4, `${capability}: move the details of “${label.trim()}” to a tooltip`);
			}
		}
	}
});

/**
 * The trap the opt-in exists for. `reference/generated/platforms.md` lists the
 * browser engines against a `Tested automatically` column of bare `Yes` cells,
 * which is exactly the shape a comparison matrix has, so shape alone tinted a
 * generated support table green and badged it with a verdict semantic the
 * reference page never claimed - and would have turned a row red on its own the
 * day the generator writes `No` for an engine that is not tested yet.
 */
test('a generated reference page keeps its Yes/No tables plain', async () => {
	const tables = tablesIn(await readFile(PLATFORMS_PAGE, 'utf8'));
	const shaped = tables.filter(readsAsVerdicts);
	assert.ok(shaped.length >= 1, 'expected the browser support table to still read as bare verdicts');

	for (const rows of tables) {
		const tree = transform(table(rows), PLATFORMS_PAGE);
		assert.deepEqual(classesOf(tree), [], `coloured table starting with row: ${rows[0]?.join(' | ')}`);
		for (const cell of cellsOf(tree)) assert.deepEqual(classesOf(cell), []);
	}

	// The same rows do get coloured on the page that asked for it, so what the
	// generated page is spared is the opt-in and not the shape of its cells.
	assert.deepEqual(classesOf(transform(table(shaped[0]), COMPARISON_PAGE)), ['verdict-table']);
});

test('a Yes/No table on a page that never asked for the colouring is left alone', () => {
	const tree = transform(table([
		['Chromium (Chrome, Edge)', 'Yes'],
		['Firefox', 'Yes'],
		['WebKit (Safari)', 'No'],
	]), 'handbook/src/content/docs/reference/generated/languages.md');

	assert.deepEqual(classesOf(tree), []);
	for (const cell of cellsOf(tree)) assert.deepEqual(classesOf(cell), []);
});

test('a render with no source path colours nothing rather than guessing', () => {
	const tree = table([['Chromium (Chrome, Edge)', 'Yes']]);
	rehypeVerdictTables()(tree);

	assert.deepEqual(classesOf(tree), []);
	for (const cell of cellsOf(tree)) assert.deepEqual(classesOf(cell), []);
});
