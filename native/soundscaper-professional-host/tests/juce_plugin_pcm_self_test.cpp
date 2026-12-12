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

} // namespace

int main()
{
	if (checkPluginPcm(2u, 2) && checkPluginPcm(2u, 4) && checkPluginPcm(0u, 2)) return 0;
	std::fputs("JUCE plug-in PCM preparation changed frame length, samples or silence.\n", stderr);
	return 1;
}
