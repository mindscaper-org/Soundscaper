// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "dsp/bitcrusher.h"

#include <algorithm>
#include <cmath>

namespace soundscaper::tracktion_backend
{
namespace
{
class BitcrusherPlugin final : public te::Plugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperBitcrusher";

	explicit BitcrusherPlugin(te::PluginCreationInfo info) : Plugin(info)
	{
		auto* undo = getUndoManager();
		bits.referTo(state, "bitDepth", undo, 8);
		hold.referTo(state, "downsampling", undo, 1.0);
		mix.referTo(state, "mix", undo, 100.0);
		dither.referTo(state, "dither", undo, 0);
		interpolation.referTo(state, "interpolation", undo, 0);
	}
	~BitcrusherPlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return "Bitcrusher"; }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }
	BusLayout getBusses() const override
	{
		const auto channels = te::ChannelConfiguration::discreteChannels(channelCount());
		return BusLayout::singleInOut(channels, channels);
	}
	int getNumOutputChannelsGivenInputs(int) override { return channelCount(); }

	void initialise(const te::PluginInitialisationInfo& info) override
	{
		const auto interval = bounded(hold, 1.0, 64.0, 1.0);
		settings = { interval, bounded(mix, 0.0, 100.0, 100.0) / 100.0, 1.0 - std::exp(-2.2 / interval),
			static_cast<std::uint32_t>(std::clamp(bits.get(), 1, 16)),
			static_cast<std::uint32_t>(std::clamp(dither.get(), 0, 4)),
			static_cast<std::uint32_t>(std::clamp(interpolation.get(), 0, 3)) };
		channels = channelCount();
		rate = info.sampleRate;
		startTime = static_cast<double>(edit.state.getProperty("soundscaperRenderStart", 0.0));
		reset();
	}
	void deinitialise() override {}
	void reset() override { soundscaper_tracktion_reset_bitcrusher(&processor); }

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
		auto* buffer = context.destBuffer;
		if (!buffer || buffer->getNumChannels() == 0 || context.bufferNumSamples <= 0 || !context.isPlaying) return;
		// Tracktion warms the graph before the requested interval. The hold
		// clock and seeded dither start at the first requested programme frame.
		const auto leading = std::llround((startTime - context.editTime.getStart().inSeconds()) * rate);
		const auto skip = std::clamp(leading, 0LL, static_cast<long long>(context.bufferNumSamples));
		if (skip == context.bufferNumSamples) return;
		soundscaper_tracktion_process_bitcrusher(&processor, &settings, buffer->getArrayOfWritePointers(),
			static_cast<std::size_t>(std::min(channels, buffer->getNumChannels())),
			static_cast<std::size_t>(context.bufferStartSample + skip), static_cast<std::size_t>(context.bufferNumSamples - skip));
	}

	void restorePluginStateFromValueTree(const juce::ValueTree& value) override
	{
		te::copyPropertiesToCachedValues(value, bits, hold, mix, dither, interpolation);
	}

private:
	int channelCount() const
	{
		return std::clamp(static_cast<int>(state.getProperty("soundscaperBitcrusherChannels", 2)), 1, 32);
	}

	static double bounded(double value, double minimum, double maximum, double fallback)
	{
		return std::isfinite(value) ? std::clamp(value, minimum, maximum) : fallback;
	}

	juce::CachedValue<int> bits, dither, interpolation;
	juce::CachedValue<double> hold, mix;
	BitcrusherSettings settings{};
	BitcrusherState processor{};
	double rate = 48'000.0;
	double startTime = 0.0;
	int channels = 2;
};
}

void registerBitcrusherPlugin(te::Engine& engine)
{
	engine.getPluginManager().createBuiltInType<BitcrusherPlugin>();
}
}
