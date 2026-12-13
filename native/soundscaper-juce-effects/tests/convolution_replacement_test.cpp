/* SPDX-License-Identifier: AGPL-3.0-only */

#include "processor.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

void require(bool value, const char *message);
extern thread_local bool processing;
extern thread_local std::size_t realtimeAllocations;

namespace {

void checkReplacementForBlockSize(int blockSize)
{
	using namespace soundscaper::effects;
	constexpr int fadeFrames = 2048;
	constexpr double rate = 48000;
	const int transitionBlocks = (fadeFrames + blockSize - 1) / blockSize;
	const auto allocationsBefore = realtimeAllocations;
	Processor reverb(Kind::convolution);
	juce::AudioBuffer<float> ir(1, 1), audio(2, blockSize);
	const auto replace = [&](float gain, const char *name) {
		ir.setSample(0, 0, gain);
		require(reverb.setImpulse(ir, rate, name), "prepare replacement impulse response");
	};
	const auto render = [&](float from, float to, int start, const char *message) {
		juce::FloatVectorOperations::fill(audio.getWritePointer(0), 0.75f, blockSize);
		juce::FloatVectorOperations::fill(audio.getWritePointer(1), -0.5f, blockSize);
		processing = true;
		const bool rendered = reverb.process(audio);
		processing = false;
		require(rendered, "render convolution transition");
		for (int frame = 0; frame < blockSize; ++frame) {
			const float alpha = std::min(1.0f, static_cast<float>(start + frame + 1) / fadeFrames);
			const float gain = (1.0f - alpha) * from + alpha * to;
			const float left = audio.getSample(0, frame), right = audio.getSample(1, frame);
			if (!(std::abs(left - 0.75f * gain) <= 1e-5f && std::abs(right + 0.5f * gain) <= 1e-5f)) {
				std::fprintf(stderr, "%s at sample %d, rendered %.7f/%.7f with expected gain %.7f\n",
					message, start + frame, static_cast<double>(left), static_cast<double>(right), static_cast<double>(gain));
				require(false, message);
			}
		}
	};

	replace(1.0f, "Original");
	require(reverb.setParameter(0, 1.0) && reverb.prepare(rate, blockSize), "prepare fully wet convolution");
	render(1.0f, 1.0f, 0, "original response");

	replace(0.25f, "First replacement");
	render(1.0f, 0.25f, 0, "first transition");
	replace(0.5f, "Intermediate queued replacement");
	render(1.0f, 0.25f, blockSize, "queued replacement interrupted the first transition");
	replace(-0.5f, "Latest queued replacement");
	for (int block = 2; block < transitionBlocks; ++block)
		render(1.0f, 0.25f, block * blockSize, "first transition after another queued replacement");
	for (int block = 0; block < transitionBlocks; ++block)
		render(0.25f, -0.5f, block * blockSize, "second transition uses the latest queued replacement");
	render(-0.5f, -0.5f, 0, "latest replacement remains active");

	replace(0.125f, "Transition before reset");
	render(-0.5f, 0.125f, 0, "transition before reset");
	replace(0.75f, "Queued replacement at reset");
	require(reverb.reset(), "reset during an active transition");
	render(0.75f, 0.75f, 0, "reset installs the latest response without a stale transition");
	require(realtimeAllocations == allocationsBefore, "impulse transitions allocated on the audio thread");
}

}

void checkConvolutionReplacement()
{
	checkReplacementForBlockSize(256);
	checkReplacementForBlockSize(257);
}
