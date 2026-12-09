import { HANDBOOK_SOURCE_LOCALE, handbookLocaleForPath, handbookLocaleRoute } from '../../../scripts/lib/handbook-locales.mjs';
import { handbookPlan } from '../../../scripts/lib/product-web-routing.mjs';
import { DEFAULT_SOUNDSCAPER_EDITOR_URL, soundscaperEditorUrl } from '../soundscaper-editor-links.mjs';

const PRODUCT_ORIGINS = Object.freeze({
	soundscaper: 'https://soundscaper.org',
	framescaper: 'https://framescaper.org',
	motionscaper: 'https://motionscaper.org',
});

/**
 * Rebases the root-absolute links handbook Markdown is written with.
 *
 * The handbook is served from a path on the product origin, so `/reference/`
 * in a Markdown source is not the page it names - on `soundscaper.org` that
 * path belongs to the editor, and a single-segment one such as
 * `/soundscaper/` collides with a locale document route. Astro rebases the
 * links its own components render but leaves Markdown link targets exactly as
 * written, so this transform supplies the base for them.
 *
 * A translated page carries the English links it was translated from, and a
 * reader who follows one must stay in the language they are reading, so the
 * page's own locale is supplied with the base. Starlight generates a route for
 * every page in every language and fills an untranslated one with the English
 * text, so a link into a language never lands on a page that does not exist.
 *
 * Images are the exception: they live in `public/` and are the same file in
 * every language, so they take the base alone.
 *
 * Authoring stays base-free and language-free on purpose.
 * `scripts/lib/handbook-content-check.mjs` resolves the same root-absolute
 * targets against the page tree to prove every one of them names a page that
 * exists, and a base written into the sources would have to be stripped again
 * there and re-checked here.
 */
const CONTENT_MARKER = 'src/content/docs/';

function rebaseImage(value, base) {
	if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return value;
	return value === base || value.startsWith(`${base}/`) ? value : `${base}${value}`;
}

function productPrefix(base, locale) {
	const route = handbookLocaleRoute(locale);
	return route === '/' ? base : `${base}${route.replace(/\/$/u, '')}`;
}

function productPath(value, product) {
	const sourcePrefix = `/${product}`;
	if (value === sourcePrefix) return '/';
	return value.startsWith(`${sourcePrefix}/`)
		? value.slice(sourcePrefix.length)
		: null;
}

function rebaseLink(value, productId, prefix, base) {
	if (typeof value !== 'string') return value;
	if (value.startsWith('https://soundscaper.org/framescaper/')) {
		return value.replace('https://soundscaper.org/framescaper/', 'https://framescaper.org/');
	}
	if (!value.startsWith('/') || value.startsWith('//')) return value;
	if (value === base || value.startsWith(`${base}/`)) return value;
	// Astro's Markdown slug removes periods from model IDs such as v1.0.
	value = value.replace(/^(\/reference\/local-models\/)([\w.-]+)(?=\/|[?#]|$)/u,
		(_match, prefix, modelId) => `${prefix}${modelId.replaceAll('.', '')}`);
	if (value === '/') return `${prefix}/`;
	for (const target of ['framescaper', 'motionscaper']) {
		const path = productPath(value, target);
		if (path !== null) return `${target === productId ? '' : PRODUCT_ORIGINS[target]}${prefix}${path}`;
	}
	return `${productId === 'soundscaper' ? '' : PRODUCT_ORIGINS.soundscaper}${prefix}${value}`;
}

function rewriteLinkText(node, from, to) {
	for (const child of node?.children ?? []) {
		if (child?.type === 'text') {
			child.value = child.value.replaceAll(from, to);
		} else rewriteLinkText(child, from, to);
	}
}

/** The locale a page is written in, from the content path Astro renders it from. */
function localeOfDocument(file) {
	const path = String(file?.path ?? file?.history?.at(-1) ?? '').replaceAll('\\', '/');
	const index = path.lastIndexOf(CONTENT_MARKER);
	return index < 0 ? HANDBOOK_SOURCE_LOCALE : handbookLocaleForPath(path.slice(index + CONTENT_MARKER.length));
}

function visit(node, productId, prefix, base, editorUrl) {
	if (node?.type === 'element') {
		if (node.tagName === 'a' && node.properties?.href) {
			const { href } = node.properties;
			if (href === DEFAULT_SOUNDSCAPER_EDITOR_URL) {
				node.properties.href = editorUrl;
				rewriteLinkText(node, 'soundscaper.org/en', editorUrl.slice('https://'.length, -1));
			} else {
				node.properties.href = rebaseLink(href, productId, prefix, base);
				if (typeof href === 'string' && href.startsWith('https://soundscaper.org/framescaper/')) {
					rewriteLinkText(node, 'soundscaper.org/framescaper/', 'framescaper.org/');
				}
			}
		}
		if (node.tagName === 'img' && node.properties?.src) node.properties.src = rebaseImage(node.properties.src, base);
	}
	for (const child of node?.children ?? []) visit(child, productId, prefix, base, editorUrl);
}

export default function rehypeHandbookBase({ productId = 'soundscaper' } = {}) {
	if (!Object.hasOwn(PRODUCT_ORIGINS, productId)) {
		throw new Error(`Unsupported handbook product: ${String(productId)}.`);
	}
	const base = handbookPlan(productId).basePath;
	return (tree, file) => {
		const locale = localeOfDocument(file);
		visit(tree, productId, productPrefix(base, locale), base, soundscaperEditorUrl(locale));
	};
}
