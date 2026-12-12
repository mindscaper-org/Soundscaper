/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_JUCE_PLUGIN_PCM_H
#define SOUNDSCAPER_JUCE_PLUGIN_PCM_H

#include <juce_audio_basics/juce_audio_basics.h>

#include <cstdint>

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

} // namespace soundscaper

#endif
