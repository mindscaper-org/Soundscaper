/* SPDX-License-Identifier: AGPL-3.0-only */

export const PRODUCT_IDS = Object.freeze(['soundscaper', 'framescaper', 'lightscaper', 'motionscaper']);

const PRODUCT_ID_SET = new Set(PRODUCT_IDS);

// Register conversion edges independently of navigation and product identity.
// Lightscaper's editable still conversion is introduced with its L5 consumer.
const EDITABLE_COPY_DESTINATIONS = deepFreeze({
	soundscaper: ['framescaper'],
	framescaper: ['soundscaper'],
	lightscaper: [],
	motionscaper: [],
});

export const PRODUCT_IDENTITIES = deepFreeze({
	soundscaper: {
		id: 'soundscaper',
		name: 'Soundscaper',
		basePath: '',
		defaultWorkspace: 'modern',
	},
	framescaper: {
		id: 'framescaper',
		name: 'Framescaper',
		basePath: '/framescaper',
		defaultWorkspace: 'video-editor',
	},
	lightscaper: {
		id: 'lightscaper',
		name: 'Lightscaper',
		basePath: '/lightscaper',
		defaultWorkspace: 'photo-library',
	},
	motionscaper: {
		id: 'motionscaper',
		name: 'Motionscaper',
		basePath: '/motionscaper',
		defaultWorkspace: 'motion',
	},
});

export function normalizeProductId(value = 'soundscaper') {
	const productId = String(value || 'soundscaper').toLowerCase();
	if (!PRODUCT_ID_SET.has(productId)) throw new RangeError(`Unsupported editor product: ${productId}.`);
	return productId;
}

export function productIdentity(value = 'soundscaper') {
	return PRODUCT_IDENTITIES[normalizeProductId(value)];
}

export function productLocalePath(product, locale, options = {}) {
	const identity = productIdentity(product);
	const localeSegment = encodeURIComponent(String(locale || 'en'));
	const embedSegment = options.embedded ? '/embed' : '';
	return `${identity.basePath}${embedSegment}/${localeSegment}/`;
}

export function otherProductIds(product) {
	const selected = normalizeProductId(product);
	return Object.freeze(PRODUCT_IDS.filter((id) => id !== selected));
}

/** Legacy two-product handoff; new callers choose an explicit destination. */
export function otherProductId(product, destination) {
	const selected = normalizeProductId(product);
	if (destination !== undefined) {
		const target = normalizeProductId(destination);
		if (target === selected) throw new RangeError('Destination must differ.');
		return target;
	}
	const [target] = EDITABLE_COPY_DESTINATIONS[selected];
	if (target === undefined) throw new RangeError(`No editable-copy destination is registered for product: ${selected}.`);
	return target;
}


function deepFreeze(value) {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
	for (const child of Object.values(value)) deepFreeze(child);
	return Object.freeze(value);
}
