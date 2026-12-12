/* SPDX-License-Identifier: AGPL-3.0-only */

#include "juce_plugin_pcm.h"

#include <algorithm>
#include <array>
#include <cstdio>
#include <cstring>

namespace {

bool checkPluginPcm(std::uint32_t inputChannels, int channels)
{
	constexpr int capacity = 64;
	juce::AudioBuffer<float> buffer;
	buffer.setSize(channels, capacity, false, true, false);
	std::array<float, capacity> left{}, right{};
	const std::array<float, capacity> silence{};
	for (int frame = 0; frame < capacity; ++frame) {
		left[frame] = -static_cast<float>(frame) / capacity;
		right[frame] = static_cast<float>(frame + 1) / capacity;
	}
	const float *const inputs[] = { left.data(), right.data() };
	for (const int frames : { capacity, 13, 31, 1, 63, capacity }) {
		buffer.setSize(channels, capacity, false, false, true);
		for (int channel = 0; channel < channels; ++channel) {
			std::fill_n(buffer.getWritePointer(channel), capacity, 0.375F);
		}
		if (!soundscaper::prepareJucePluginBlock(buffer, inputChannels == 0u ? nullptr : inputs, inputChannels, frames)
			|| buffer.getNumSamples() != frames || buffer.getNumChannels() != channels
			|| buffer.hasBeenCleared() != (inputChannels == 0u)) return false;
		for (int channel = 0; channel < channels; ++channel) {
			const float *expected = static_cast<std::uint32_t>(channel) < inputChannels ? inputs[channel] : silence.data();
			if (std::memcmp(buffer.getReadPointer(channel), expected, static_cast<std::size_t>(frames) * sizeof(float)) != 0) {
				return false;
			}
		}
	}
	return true;
}

bool checkPluginOutput(int frames, bool packed, bool overlapping, bool direct)
{
	constexpr int capacity = 256;
	juce::AudioBuffer<float> scratch(2, capacity);
	std::array<float, capacity> left{}, right{}, otherOutput{};
	std::array<float, 2 * capacity> output{};
	std::array<float, capacity> expectedLeft{}, expectedRight{};
	for (int frame = 0; frame < frames; ++frame) {
		left[frame] = -static_cast<float>(frame) / capacity;
		right[frame] = static_cast<float>(frame + 1) / capacity;
		expectedLeft[frame] = left[frame] * 0.5f;
		expectedRight[frame] = right[frame] * 0.5f;
	}
	const float *inputs[] = { left.data(), right.data() };
	float *outputs[] = { output.data(), packed ? output.data() + frames : otherOutput.data() };
	if (overlapping) {
		outputs[0] = right.data();
		outputs[1] = left.data();
	}
	unsigned int calls = 0u;
	bool routed = false;
	const auto status = soundscaper::processJucePluginPcm(scratch, inputs, 2u, outputs, 2u, frames,
		[&](juce::AudioBuffer<float> &block) {
			++calls;
			routed = block.getNumSamples() == frames && block.getNumChannels() == 2
				&& block.getReadPointer(0) == (direct ? outputs[0] : scratch.getReadPointer(0));
			block.applyGain(0.5f);
		});
	const auto bytes = static_cast<std::size_t>(frames) * sizeof(float);
	return status == SOUNDSCAPER_PRO_OK && calls == 1u && routed
		&& std::memcmp(outputs[0], expectedLeft.data(), bytes) == 0
		&& std::memcmp(outputs[1], expectedRight.data(), bytes) == 0;
}

} // namespace

int main()
{
	if (checkPluginPcm(2u, 2) && checkPluginPcm(2u, 4) && checkPluginPcm(0u, 2)
		&& checkPluginOutput(128, true, false, true) && checkPluginOutput(16, true, false, false)
		&& checkPluginOutput(128, true, true, false) && checkPluginOutput(128, false, false, false)) return 0;
	std::fputs("JUCE plug-in PCM preparation changed frame length, samples or silence.\n", stderr);
	return 1;
}
