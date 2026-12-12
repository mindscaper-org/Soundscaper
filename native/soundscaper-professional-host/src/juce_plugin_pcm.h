/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_JUCE_PLUGIN_PCM_H
#define SOUNDSCAPER_JUCE_PLUGIN_PCM_H

#include "professional_host_api.h"

#include <juce_audio_basics/juce_audio_basics.h>

#include <cstdint>
#include <cstring>

namespace soundscaper {

inline bool prepareJucePluginBlock(juce::AudioBuffer<float> &buffer,
	const float *const *inputs, std::uint32_t inputChannels, int frames)
{
	// Match the block length so a stateful plug-in stays on the project timeline.
	const int channels = buffer.getNumChannels();
	buffer.setSize(channels, frames, false, false, true);
	if (inputChannels == 0u) {
		buffer.clear();
	} else {
		for (int channel = static_cast<int>(inputChannels); channel < channels; ++channel) {
			buffer.clear(channel, 0, frames);
		}
	}
	for (std::uint32_t channel = 0u; channel < inputChannels; ++channel) {
		if (inputs == nullptr || inputs[channel] == nullptr) return false;
		buffer.copyFrom(static_cast<int>(channel), 0, inputs[channel], frames);
	}
	return true;
}

inline bool canProcessInJuceOutput(const float *const *inputs, std::uint32_t inputChannels,
	float **outputs, std::uint32_t outputChannels, std::size_t planeBytes)
{
	if (outputChannels == 0u || outputChannels > 2u || inputChannels > outputChannels
		|| outputs == nullptr || outputs[0] == nullptr || (inputChannels > 0u && inputs == nullptr)) return false;
	const auto firstOutput = reinterpret_cast<std::uintptr_t>(outputs[0]);
	if (outputChannels == 2u && (outputs[1] == nullptr
		|| reinterpret_cast<std::uintptr_t>(outputs[1]) - firstOutput != planeBytes)) return false;
	const auto outputBytes = outputChannels * planeBytes;
	for (std::uint32_t channel = 0u; channel < inputChannels; ++channel) {
		if (inputs[channel] == nullptr) return false;
		const auto input = reinterpret_cast<std::uintptr_t>(inputs[channel]);
		const bool overlaps = input < firstOutput ? firstOutput - input < planeBytes : input - firstOutput < outputBytes;
		if (overlaps) return false;
	}
	return true;
}

template <typename Process>
soundscaper_pro_status processJucePluginPcm(juce::AudioBuffer<float> &scratch,
	const float *const *inputs, std::uint32_t inputChannels, float **outputs,
	std::uint32_t outputChannels, int frames, Process &&process)
{
	const auto planeBytes = static_cast<std::size_t>(frames) * sizeof(float);
	// The scratch path costs less for short blocks.
	if (frames >= 128 && scratch.getNumChannels() == static_cast<int>(outputChannels)
		&& canProcessInJuceOutput(inputs, inputChannels, outputs, outputChannels, planeBytes)) {
		juce::AudioBuffer<float> output(outputs, static_cast<int>(outputChannels), frames);
		if (!prepareJucePluginBlock(output, inputs, inputChannels, frames)) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		process(output);
		return SOUNDSCAPER_PRO_OK;
	}
	if (!prepareJucePluginBlock(scratch, inputs, inputChannels, frames)) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	process(scratch);
	for (std::uint32_t channel = 0u; channel < outputChannels; ++channel) {
		if (outputs == nullptr || outputs[channel] == nullptr) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
		std::memcpy(outputs[channel], scratch.getReadPointer(static_cast<int>(channel)), planeBytes);
	}
	return SOUNDSCAPER_PRO_OK;
}

} // namespace soundscaper

#endif
