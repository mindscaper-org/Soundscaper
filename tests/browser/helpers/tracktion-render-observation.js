/* SPDX-License-Identifier: AGPL-3.0-only */

export async function observeTracktionRenders(page) {
	await page.addInitScript(() => {
		globalThis.tracktionRenderRanges = [];
		globalThis.tracktionStreamRanges = [];
		const postMessage = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...args) {
			if (message?.request?.kind === 'renderPcmStream') {
				const { start, end } = message.request;
				globalThis.tracktionStreamRanges.push({ start, end });
			}
			if (message?.request?.kind === 'renderPcm') {
				const { start, end } = message.request;
				const observe = ({ data }) => {
					if (data.id !== message.id) return;
					this.removeEventListener('message', observe);
					if (!data.error && data.output instanceof ArrayBuffer) globalThis.tracktionRenderRanges.push({ start, end });
				};
				this.addEventListener('message', observe);
			}
			return Reflect.apply(postMessage, this, [message, ...args]);
		};
	});
}
