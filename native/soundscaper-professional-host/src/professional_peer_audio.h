/* SPDX-License-Identifier: AGPL-3.0-only */

#ifndef SOUNDSCAPER_PROFESSIONAL_PEER_AUDIO_H
#define SOUNDSCAPER_PROFESSIONAL_PEER_AUDIO_H

#include "professional_host_api.h"
#include "professional_peer_codec.h"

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
		// Version, operation, status, payload length, and the payload header.
		constexpr std::size_t responseHeaderBytes = 2u + 2u * sizeof(uint32_t) + payloadHeaderBytes;
		const auto planeBytes = static_cast<std::size_t>(frames) * sizeof(float);
		if (outputCount > (codec::maximumFrameBytes - responseHeaderBytes) / planeBytes) {
			return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		}
		outputs.resize(outputCount);
		outputPointers.resize(outputCount);
		for (uint32_t channel = 0u; channel < outputCount; ++channel) {
			outputs[channel].assign(frames, 0.0f);
			outputPointers[channel] = outputs[channel].data();
		}
		const auto status = soundscaper_pro_plugin_process(plugin, inputPointers.data(), inputCount,
			outputPointers.data(), outputCount, frames);
		if (status != SOUNDSCAPER_PRO_OK) return status;
		writer.reserveAdditional(payloadHeaderBytes + outputCount * planeBytes);
		if (!writer.unsigned32(soundscaper_pro_plugin_latency(plugin))
			|| !writer.unsigned32(outputCount)) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		for (const auto &channel : outputs) if (!writer.floats(channel)) return SOUNDSCAPER_PRO_STATE_TOO_LARGE;
		return SOUNDSCAPER_PRO_OK;
	}

private:
	std::vector<std::vector<float>> inputs, outputs;
	std::vector<const float *> inputPointers;
	std::vector<float *> outputPointers;
};

} // namespace soundscaper::professional

#endif
