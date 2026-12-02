/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import test from 'node:test';

import { PROJECT_SCHEMA_VERSION, SOUNDSCAPER_PROJECT_SCHEMA_FAMILY } from '../src/common/editor/project-schema-identity.ts';
import { parseScapeProjectDocument, serializeScapeProjectDocument } from '../src/common/editor/scape-project-document.ts';

test('Scape uses native Base64 decoding only after canonical binary admission', (context) => {
	const bytes = Uint8Array as typeof Uint8Array & { fromBase64: (value: string) => Uint8Array };
	if (typeof bytes.fromBase64 !== 'function') return context.skip('Requires the native Uint8Array Base64 decoder.');
	const decoder = context.mock.method(bytes, 'fromBase64');
	const payload = {
		schemaFamily: SOUNDSCAPER_PROJECT_SCHEMA_FAMILY,
		schemaVersion: PROJECT_SCHEMA_VERSION,
		opaqueExtensions: { payloads: [Uint8Array.of(254), Uint8Array.of(5, 6).buffer, Uint8Array.of(1, 2, 3)] },
	};
	const text = serializeScapeProjectDocument(payload);
	assert.deepEqual(parseScapeProjectDocument(text), payload);
	assert.equal(decoder.mock.callCount(), 3);
	assert.throws(() => parseScapeProjectDocument(text.replace('/g==', '/h==')), /base64 is noncanonical/u);
	assert.equal(decoder.mock.callCount(), 3);
	assert.throws(() => parseScapeProjectDocument(text, { limits: { maximumPayloadBytes: 2 } }), /payload exceeds its byte limit/u);
	assert.equal(decoder.mock.callCount(), 3);
	decoder.mock.restore();
	const descriptor = Object.getOwnPropertyDescriptor(bytes, 'fromBase64')!;
	try {
		Object.defineProperty(bytes, 'fromBase64', { ...descriptor, value: undefined });
		assert.deepEqual(parseScapeProjectDocument(text), payload);
	} finally {
		Object.defineProperty(bytes, 'fromBase64', descriptor);
	}
});
