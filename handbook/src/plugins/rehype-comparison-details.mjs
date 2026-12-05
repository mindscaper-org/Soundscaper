// The verdict remains visible. Both parts of `summary :: explanation` move
// into the tooltip along with any inline formatting.
function addDetail(cell, id) {
	const [verdict, ...detail] = cell.children;
	if (!detail.length) return;
	const index = detail.findIndex((node) => node.type === 'text' && node.value.includes(' :: '));
	if (index >= 0) {
		const node = detail[index];
		const split = node.value.indexOf(' :: ');
		const summary = node.value.slice(0, split).trimEnd();
		const separator = index === 0 && !summary ? '' : /[.!?:]$/u.test(summary) ? ' ' : '. ';
		detail[index] = { ...node, value: summary + separator + node.value.slice(split + 4) };
	}
	if (detail[0].type === 'text') detail[0] = { ...detail[0], value: detail[0].value.trimStart() };
	cell.children = [{
		type: 'element',
		tagName: 'comparison-note',
		properties: {},
		children: [{
			type: 'element',
			tagName: 'button',
			properties: { type: 'button', className: ['comparison-note-trigger'], ariaDescribedBy: id,
				popoverTarget: id, popoverTargetAction: 'show' },
			children: [verdict],
		}, {
			type: 'element',
			tagName: 'span',
			properties: { id, role: 'tooltip', popover: 'auto', className: ['comparison-note-detail'] },
			children: detail,
		}],
	}];
}

export default function rehypeComparisonDetails() {
	return (tree) => {
		let count = 0;
		const visit = (node) => {
			if (node.type === 'element' && node.properties?.className?.includes('verdict-cell')) {
				addDetail(node, `comparison-detail-${++count}`);
				return;
			}
			for (const child of node.children ?? []) visit(child);
		};
		visit(tree);
	};
}
