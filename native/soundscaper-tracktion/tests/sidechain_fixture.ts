/* SPDX-License-Identifier: AGPL-3.0-only */

import assert from 'node:assert/strict';
import { strToU8 } from 'fflate';

import { wavFixture } from './wave_fixture.ts';

export function sidechainProjectEntries(configured = true): Record<string, Uint8Array> {
	const programName = 'ab'.repeat(16) + '.wav';
	const detectorName = 'ce'.repeat(16) + '.wav';
	const program = wavFixture(48_000);
	const detector = wavFixture(48_000);
	for (let frame = 0; frame < 48_000; ++frame) {
		for (let channel = 0; channel < 2; ++channel) {
			const offset = 44 + frame * 4 + channel * 2;
			program.writeInt16LE(2048, offset);
			detector.writeInt16LE(frame >= 16_000 && frame < 32_000 ? 16_384 : 0, offset);
		}
	}
	return {
		'project.tracktionedit': strToU8(`<EDIT soundscaperProjectSampleRate="48000" alwaysUseRelativePaths="1">
			<TRACK id="10" name="Program">
				${configured ? `<PLUGIN id="11" type="compressor" enabled="1" sidechainTrigger="1" sidechainSourceID="20" threshold="0.10" ratio="0.10" attack="3" release="30">
					<SIDECHAINCONNECTIONS>
						<SIDECHAINCONNECTION srcChan="0" dstChan="0"/>
						<SIDECHAINCONNECTION srcChan="1" dstChan="1"/>
						<SIDECHAINCONNECTION srcChan="2" dstChan="2"/>
					</SIDECHAINCONNECTIONS>
				</PLUGIN>` : ''}
				<PLUGIN id="12" type="volume" enabled="1"/>
				<AUDIOCLIP id="13" name="Program" source="media/${programName}" start="0" length="1" offset="0"/>
			</TRACK>
			<TRACK id="20" name="Detector">
				<PLUGIN id="21" type="volume" enabled="1"/>
				<AUDIOCLIP id="22" name="Key" source="media/${detectorName}" start="0" length="1" offset="0"/>
				${configured ? '<OUTPUTDEVICES><DEVICE name="(none)"/></OUTPUTDEVICES>' : ''}
			</TRACK>
		</EDIT>`),
		'project_info.json': strToU8('{"archive_type":1}'),
		[`media/${programName}`]: program,
		[`media/${detectorName}`]: detector,
	};
}

export function assertSidechainRender(pcm: Buffer, expectedDucked = 573): void {
	assert.equal(pcm.length, 48_000 * 4);
	for (let channel = 0; channel < 2; ++channel) {
		const [before, ducked, after] = [8_000, 24_000, 40_000].map((frame) => pcm.readInt16LE(frame * 4 + channel * 2));
		assert.equal(before, 2048);
		assert.ok(ducked !== undefined && Math.abs(ducked - expectedDucked) <= 1, `The detector should duck the program without being heard. Sample: ${ducked}`);
		assert.equal(after, 2048);
	}
}
