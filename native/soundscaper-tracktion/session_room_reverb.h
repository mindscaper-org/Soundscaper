// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_rack_settings.h"

#include <juce_dsp/juce_dsp.h>

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <memory>

extern "C" void soundscaper_tracktion_room_response(float*, float*, std::size_t, double);

namespace soundscaper::tracktion_backend
{
struct RoomReverbInsert
{
	struct Settings
	{
		double mix, decay, preDelay;
		bool operator==(const Settings&) const = default;
	};

	using PreDelay = juce::dsp::DelayLine<float, juce::dsp::DelayLineInterpolationTypes::Linear>;
	struct State
	{
		std::unique_ptr<juce::dsp::Convolution> convolution;
		std::unique_ptr<PreDelay> preDelay;
		juce::AudioBuffer<float> wetBuffer;
		float mix = 0;
	};

	static constexpr const char* xmlType = "soundscaperRoomReverb";
	static constexpr const char* effectType = "reverb";
	static constexpr const char* name = "Reverb";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 3;
	static constexpr std::size_t blockFrames = 256;

	template <typename Source>
	static Settings read(const Source& source)
	{
		return { rackSetting(source, "mix", 0, 1), rackSetting(source, "decay", .1, 10), rackSetting(source, "preDelay", 0, 1) };
	}

	static bool compatible(const Settings& a, const Settings& b)
	{
		return a.mix > 0 && b.mix > 0 && a.decay == b.decay && a.preDelay == b.preDelay;
	}

	static void allocate(State& state, double rate, int, const Settings& values)
	{
		const auto frames = std::max(1, static_cast<int>(std::round(values.decay * rate)));
		juce::AudioBuffer<float> response(2, frames);
		soundscaper_tracktion_room_response(response.getWritePointer(0), response.getWritePointer(1), static_cast<std::size_t>(frames), rate);

		// A single shared queue serves all of this process's convolution inserts.
		static juce::dsp::ConvolutionMessageQueue queue;
		state.convolution = std::make_unique<juce::dsp::Convolution>(juce::dsp::Convolution::NonUniform { 1024 }, queue);
		state.convolution->loadImpulseResponse(std::move(response), rate, juce::dsp::Convolution::Stereo::yes,
			juce::dsp::Convolution::Trim::no, juce::dsp::Convolution::Normalise::no);
		const juce::dsp::ProcessSpec spec { rate, static_cast<juce::uint32>(blockFrames), 2 };
		// Preparing here installs the response before processing the first block.
		state.convolution->prepare(spec);
		state.wetBuffer.setSize(2, static_cast<int>(blockFrames));
		state.preDelay.reset();
		if (values.preDelay > 0)
		{
			const auto delay = static_cast<float>(static_cast<float>(values.preDelay) * rate);
			state.preDelay = std::make_unique<PreDelay>(static_cast<int>(std::ceil(delay)));
			state.preDelay->prepare(spec);
			state.preDelay->setDelay(delay);
		}
	}

	static void prepare(State* state, double, const Settings* values) { state->mix = static_cast<float>(values->mix); }

	static void reset(State* state)
	{
		if (state->convolution) state->convolution->reset();
		if (state->preDelay) state->preDelay->reset();
	}

	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		if (width != 2 || !state->convolution) return;
		for (std::size_t consumed = 0; consumed < frames;)
		{
			const auto length = static_cast<int>(std::min(blockFrames, frames - consumed));
			const auto offset = start + consumed;
			for (int channel = 0; channel < 2; ++channel)
				state->wetBuffer.copyFrom(channel, 0, channels[channel] + offset, length);
			auto block = juce::dsp::AudioBlock<float>(state->wetBuffer).getSubBlock(0, static_cast<std::size_t>(length));
			const juce::dsp::ProcessContextReplacing<float> context(block);
			if (state->preDelay) state->preDelay->process(context);
			state->convolution->process(context);
			for (int channel = 0; channel < 2; ++channel)
			{
				auto* output = channels[channel] + offset;
				juce::FloatVectorOperations::multiply(output, 1.0f - state->mix, length);
				juce::FloatVectorOperations::addWithMultiply(output, state->wetBuffer.getReadPointer(channel), state->mix, length);
			}
			consumed += static_cast<std::size_t>(length);
		}
	}
};
}
