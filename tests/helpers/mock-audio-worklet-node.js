/* SPDX-License-Identifier: AGPL-3.0-only */

import { MockParam } from './mock-audio-context.js';

const retainedEffects = new Set([
	'kw-standard-effect', 'kw-audio-bitcrusher', 'kw-band-dynamics', 'kw-audacity-live-effect', 'kw-parametric-eq',
]);

export function createMockAudioWorkletNodeClass(NodeBase) {
	return class MockAudioWorkletNode extends NodeBase {
		constructor(context, name, options = {}) {
			super('audio-worklet');
			this.context = context;
			this.name = name;
			this.parameters = retainedEffects.has(name) ? new Map([['playbackRun', new MockParam(1)]]) : new Map();
			this.options = options;
			this.messages = [];
			this.readinessProbe = name === 'kw-audacity-live-effect'
				&& !context.workletNodes.some((node) => node.name === name);
			this.port = {
				onmessage: null,
				postMessage: (message) => this.messages.push(message),
				start() {},
			};
			if (name === 'kw-audacity-live-effect') queueMicrotask(() => this.port.onmessage?.({
				data: { type: 'status', status: 'ready' },
			}));
			context.workletNodes.push(this);
			context.nodeKinds.push(`audio-worklet:${name}`);
		}
	};
}
