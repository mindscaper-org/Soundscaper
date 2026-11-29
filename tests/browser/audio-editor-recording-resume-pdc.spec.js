/* SPDX-License-Identifier: AGPL-3.0-only */
import {expect,test} from './audio-editor-test-fixtures.js';
import {bootEditor,waitForProjectActivation} from './audio-editor-test-helpers.js';
import {createSoundscaperProject} from '../../src/soundscaper/editor-project.ts';
import {createAudioSource,createAudioClip,createAudioTrack} from '../../src/common/editor/project-media-factory.ts';
import {createProjectStore} from '../../src/common/editor/storage.js';
import {exportScapeProject} from '../../src/common/editor/scape-project.js';
for (const [lookahead, projectRate] of [[0, 48_000], [100, 48_000], [0, 44_100], [0, 96_000]]) test(`ordinary Record Resume postfader loopback lookahead=${lookahead} projectRate=${projectRate}`, async ({ page }) => {
	// Loop actual programme output into a real microphone MediaStream; capture PCM is not stubbed.
	await page.addInitScript(()=>{
		const Native=AudioContext,Node=AudioWorkletNode,connect=AudioNode.prototype.connect;
		const state=window.__resumePdc={context:null,stream:null,events:[],chunks:[],tracktionStarts:[]};
		function shared() {
			if (!state.context) {
				state.context = new Native({ sampleRate: 48000 });
				// The fixture owns the fixed-rate device and its microphone stream.
				// Project activation may retire its editor context while the input pool keeps that stream.
				state.context.close = async () => {};
				state.destination = state.context.createMediaStreamDestination();
				state.stream = state.destination.stream;
				// A real loopback has a causal delay. Firefox silences a feedback
				// cycle without a DelayNode, including through a MediaStream.
				state.delay = state.context.createDelay();
				state.delay.delayTime.value = 128 / 48000;
				Reflect.apply(connect, state.delay, [state.destination]);
				const track = state.stream.getAudioTracks()[0], settings = track.getSettings.bind(track);
				Object.defineProperty(track, 'getSettings', { configurable: true, value: () => ({ ...settings(),
					channelCount: state.destination.channelCount, sampleRate: 48000, latency: 128 / 48000 }) });
			}
			return state.context;
		}
		window.AudioContext=new Proxy(Native,{construct(){return shared();}});
		AudioNode.prototype.connect=function(destination,...ports){const result=Reflect.apply(connect,this,[destination,...ports]);if(this.context===state.context&&destination===state.context.destination&&this!==state.destination)Reflect.apply(connect,this,[state.delay,...ports]);return result;};
		window.AudioWorkletNode = new Proxy(Node, { construct(target, args) {
			const node = Reflect.construct(target, args);
			if (args[1] === 'soundscaper-tracktion-output' && args[2]?.processorOptions?.startFrame) {
				state.tracktionStarts.push({ context: args[0], frame: new BigInt64Array(args[2].processorOptions.startFrame) });
			}
			if (args[1] === 'kw-audio-recorder') {
				node.port.addEventListener('message', ({ data }) => {
				if (['paused', 'resumed', 'started', 'rescheduled'].includes(data.type)) state.events.push({ ...data });
					if (data.type !== 'audio-chunk') return;
					const channel = data.channels[0];
					let energy = 0;
					let peak = 0;
					for (const value of channel) {
						energy += value * value;
						peak = Math.max(peak, Math.abs(value));
					}
					state.chunks.push({ frame: data.frameStart, frames: data.frames, rms: Math.sqrt(energy / channel.length), peak });
				});
				node.port.start();
			}
			return node;
		} });
		Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
			enumerateDevices:async()=>[{kind:'audioinput',deviceId:'default',groupId:'loopback',label:'Real programme loopback'}],
			getUserMedia:async()=>{shared();await state.context.resume();return state.stream;}
		}});
	});
	const source = createAudioSource({ id: 'source', sampleRate: projectRate, channelCount: 1, frameCount: projectRate * 5 });
	const project = createSoundscaperProject({ id: `resume-pdc-${lookahead}-${projectRate}`, sampleRate: projectRate, sources: [source],
		clips: [createAudioClip({ id: 'bed', title: 'Programme', sourceId: source.id, durationFrames: source.frameCount })],
		tracks: [createAudioTrack({ id: 'track', name: 'Programme', clipIds: ['bed'], effects: lookahead
			? [{ id: 'compressor', type: 'audacity-compressor', enabled: true, params: { lookaheadMs: lookahead } }] : [] })] });
	const store = createProjectStore({ indexedDB: null, preferOpfs: false, databaseName: crypto.randomUUID() });
	let buffer;
	try {
		const writer = await store.beginSourceWrite(source.storageKey, source);
		for (let offset = 0; offset < source.frameCount; offset += source.chunkFrames) {
			const length = Math.min(source.chunkFrames, source.frameCount - offset);
			await writer.write([Float32Array.from({ length }, (_, frame) => .2 * Math.sin(2 * Math.PI * 512 * (frame + offset) / projectRate))]);
		}
		await writer.commit();
		const { blob } = await exportScapeProject(project, store);
		buffer = Buffer.from(await blob.arrayBuffer());
	} finally { await store.close(); }
	const editor=await bootEditor(page,'/embed/en/');await editor.locator('[data-aup4-input]').setInputFiles({name:'Programme.sscape',mimeType:'application/zip',buffer});await expect(editor).toHaveAttribute('data-project-id',project.id);await waitForProjectActivation(editor);
	const record=editor.locator('[data-transport="record"] .kw-audio-editor__split-button-main button');await expect(record).toBeEnabled();await record.click();
	await expect(record).toHaveAccessibleName('Pause recording');
	if (!lookahead) {
		await expect.poll(() => page.evaluate(() => {
			const state = window.__resumePdc;
			const output = state.tracktionStarts[0];
			const capture = state.events.findLast(event => event.type === 'started' || event.type === 'rescheduled');
			return output && capture && output.context === state.context ? capture.startFrame - Number(Atomics.load(output.frame, 0)) : null;
		})).toBe(0);
	}
	await expect.poll(()=>page.evaluate(()=>window.__resumePdc.chunks.some(c=>c.rms>.02))).toBe(true);
	await record.click();await expect(record).toHaveAccessibleName('Resume recording');await expect.poll(()=>page.evaluate(()=>window.__resumePdc.events.some(e=>e.type==='paused'))).toBe(true);
	const paused=await page.evaluate(()=>window.__resumePdc.context.currentTime);await expect.poll(()=>page.evaluate(()=>window.__resumePdc.context.currentTime)).toBeGreaterThan(paused+.2);
	await record.click();await expect(record).toHaveAccessibleName('Pause recording');
	if (!lookahead) {
		await expect.poll(() => page.evaluate(() => {
			const state = window.__resumePdc;
			const output = state.tracktionStarts[1];
			const capture = state.events.find(event => event.type === 'resumed');
			return output && capture && output.context === state.context ? capture.frame - Number(Atomics.load(output.frame, 0)) : null;
		})).toBe(0);
	}
	await expect.poll(()=>page.evaluate(()=>{const resumed=window.__resumePdc.events.find(e=>e.type==='resumed');return resumed&&window.__resumePdc.chunks.some(c=>c.frame>=resumed.frame);})).toBe(true);
	await expect.poll(()=>page.evaluate(()=>{const state=window.__resumePdc,resumed=state.events.find(e=>e.type==='resumed');return resumed&&state.chunks.some(c=>c.frame>=resumed.frame+4096&&c.rms>.02);})).toBe(true);
	const actual=await page.evaluate(()=>{const state=window.__resumePdc,resumed=state.events.find(e=>e.type==='resumed');return{events:state.events,chunks:state.chunks.filter(c=>c.frame>=resumed.frame),before:state.chunks.filter(c=>c.frame<resumed.frame)};});await editor.getByRole('button',{name:'Stop',exact:true}).click();expect(actual.chunks[0].rms,'Resume must not insert a silent recording block before the backing graph becomes audible').toBeGreaterThan(.02);
});
