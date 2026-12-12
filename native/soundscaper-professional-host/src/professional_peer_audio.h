/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PROFESSIONAL_PEER_AUDIO_H
#define SOUNDSCAPER_PROFESSIONAL_PEER_AUDIO_H

#include "professional_host_api.h"
#include "professional_peer_codec.h"

#include <array>
#include <cstddef>
#include <vector>

namespace soundscaper::professional {

constexpr uint32_t maximumAudioBlockFrames = 65536u;

class PeerPluginAudio {
public:
	soundscaper_pro_status process(soundscaper_pro_plugin_instance *plugin, codec::Reader &reader,
		codec::Writer &writer, uint32_t expectedInputs, uint32_t expectedOutputs)
	{
		uint32_t frames = 0u, inputCount = 0u, outputCount = 0u;
		if (plugin == nullptr || !reader.unsigned32(frames) || frames == 0u || frames > maximumAudioBlockFrames
			|| !reader.unsigned32(inputCount) || inputCount != expectedInputs) {
			return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		}
		inputs.resize(inputCount);
		inputPointers.resize(inputCount);
		for (uint32_t channel = 0u; channel < inputCount; ++channel) {
			if (!reader.floats(inputs[channel], frames)) return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
			inputPointers[channel] = inputs[channel].data();
		}
		if (!reader.unsigned32(outputCount) || outputCount != expectedOutputs || !reader.done()) {
			return SOUNDSCAPER_PRO_PLUGIN_MALFORMED;
		}
		constexpr std::size_t payloadHeaderBytes = 2u * sizeof(uint32_t); // Latency and channel count.
		constexpr std::size_t responseHeaderBytes = codec::replyPrefixBytes + payloadHeaderBytes;
		const auto planeBytes = static_cast<std::size_t>(frames) * sizeof(float);
		if (outputCount > outputPointers.size()
			|| outputCount > (codec::maximumFrameBytes - responseHeaderBytes) / planeBytes) {
			return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		}
		outputs.assign(static_cast<std::size_t>(outputCount) * frames, 0.0f);
		for (uint32_t channel = 0u; channel < outputCount; ++channel) {
			outputPointers[channel] = outputs.data() + static_cast<std::size_t>(channel) * frames;
		}
		const auto status = soundscaper_pro_plugin_process(plugin, inputPointers.data(), inputCount,
			outputCount > 0u ? outputPointers.data() : nullptr, outputCount, frames);
		if (status != SOUNDSCAPER_PRO_OK) return status;
		writer.reserveAdditional(payloadHeaderBytes + outputCount * planeBytes);
		if (!writer.unsigned32(soundscaper_pro_plugin_latency(plugin))
			|| !writer.unsigned32(outputCount)) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		return writer.floats(outputs) ? SOUNDSCAPER_PRO_OK : SOUNDSCAPER_PRO_STATE_TOO_LARGE;
	}

private:
	std::vector<std::vector<float>> inputs;
	std::vector<float> outputs;
	std::vector<const float *> inputPointers;
	std::array<float *, SOUNDSCAPER_PRO_MAX_CHANNELS> outputPointers;
};

} // namespace soundscaper::professional

#endif
