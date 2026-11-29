/* SPDX-License-Identifier: AGPL-3.0-only */

// Observe the real output worklet after it consumes native PCM. The cursor
// identifies actual frames, excluding padding and underrun silence.
const captureOutput = channels => `
const registerListeningProcessor = (name, Processor) => registerProcessor(name, class extends Processor {
	constructor(options) {
		super(options);
		this.captureCursor = new Int32Array(options.processorOptions.output, 0, 2);
	}
	process(inputs, outputs, parameters) {
		const before = Atomics.load(this.captureCursor, 1);
		const running = super.process(inputs, outputs, parameters);
		const count = (Atomics.load(this.captureCursor, 1) - before) >>> 0;
		if (count) {
			const channels = ${JSON.stringify(channels)}.map(index => outputs[0][index]);
			const samples = new Float32Array(count * channels.length);
			for (let frame = 0; frame < count; frame++) {
				for (let index = 0; index < channels.length; index++) samples[frame * channels.length + index] = channels[index][frame];
			}
			this.port.postMessage(samples, [samples.buffer]);
		}
		return running;
	}
});
`;

export async function installTracktionListeningCapture(page, channel = 0) {
	const channels = Array.isArray(channel) ? channel : [channel];
	const capture = captureOutput(channels);
	const routedPath = page.context().browser().browserType().name() === 'chromium' ? null : '/__test__/tracktion-listening-capture.worklet.js';
	if (routedPath) await page.route(`**${routedPath}`, async (route) => {
		const original = new URL('/tracktion/tracktion-audio-worklet.js', route.request().url()).href;
		const response = await route.fetch({ url: original });
		const source = (await response.text()).replace('registerProcessor(', 'registerListeningProcessor(');
		await route.fulfill({ contentType: 'text/javascript', body: capture + source });
	});
	await page.addInitScript(({ source, routedPath, width }) => {
		const listening = globalThis.__tracktionListening = { streams: [], legacyClicks: 0, settings: [], rackEdits: [] };
		globalThis.AudioContext = new Proxy(AudioContext, {
			construct(target, args) {
				const context = Reflect.construct(target, args);
				const worklet = context.audioWorklet;
				const add = worklet.addModule.bind(worklet);
				worklet.addModule = async (path, options) => {
					if (!new URL(path, location.href).pathname.endsWith('/tracktion-audio-worklet.js')) return await add(path, options);
					if (routedPath) return await add(routedPath, options);
					const response = await fetch(path);
					const workletSource = (await response.text()).replace('registerProcessor(', 'registerListeningProcessor(');
					const captured = URL.createObjectURL(new Blob([source, workletSource], { type: 'text/javascript' }));
					try { await add(captured, options); } finally { URL.revokeObjectURL(captured); }
				};
				return context;
			},
		});
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (message, ...ports) {
			if (message?.request?.kind === 'setPlaybackMonitoring') listening.settings.push(message.request);
			if (message?.request?.kind === 'setRackEffectSettings') {
				listening.rackEdits.push({ ...message.request, frame: (listening.streams.at(-1)?.length ?? 0) / width });
			}
			return Reflect.apply(post, this, [message, ...ports]);
		};
		const start = OscillatorNode.prototype.start;
		OscillatorNode.prototype.start = function (...args) {
			listening.legacyClicks += 1;
			return Reflect.apply(start, this, args);
		};
		globalThis.AudioWorkletNode = new Proxy(AudioWorkletNode, {
			construct(target, args) {
				const node = Reflect.construct(target, args);
				if (args[1] === 'soundscaper-tracktion-output') {
					const pcm = [];
					listening.streams.push(pcm);
					node.port.addEventListener('message', ({ data }) => { if (data instanceof Float32Array) pcm.push(...data); });
					node.port.start();
				}
				return node;
			},
		});
	}, { source: capture, routedPath, width: channels.length });
}

export async function toggleVisibleMetronome(page, editor) {
	await editor.getByRole('button', { name: 'Customize toolbar', exact: true }).click();
	await page.getByRole('dialog', { name: 'Customize toolbar', exact: true }).getByRole('checkbox', { name: 'Metronome', exact: true }).click();
	await page.keyboard.press('Escape');
	const toggle = editor.getByRole('button', { name: 'Metronome', exact: true });
	await toggle.click();
	return toggle;
}
