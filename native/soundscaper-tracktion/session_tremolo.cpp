// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <tracktion_graph/tracktion_graph.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <stdexcept>

namespace soundscaper::tracktion_backend
{
extern "C" void soundscaper_tracktion_tremolo(double*, double increment, double depth, std::uint32_t waveform,
	float* const*, std::size_t width, std::size_t start, std::size_t frames);

namespace
{
class TremoloPlugin final : public te::Plugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperTremolo";

	explicit TremoloPlugin(te::PluginCreationInfo info) : Plugin(info)
	{
		auto* undo = getUndoManager();
		frequency.referTo(state, "frequency", undo, 4.0);
		depth.referTo(state, "depth", undo, 40.0);
		phaseDegrees.referTo(state, "phase", undo, 0.0);
		waveform.referTo(state, "waveform", undo, 0);
	}
	~TremoloPlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return "Tremolo"; }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }
	BusLayout getBusses() const override
	{
		const auto channels = te::ChannelConfiguration::discreteChannels(channelCount());
		return BusLayout::singleInOut(channels, channels);
	}
	int getNumOutputChannelsGivenInputs(int inputs) override { return std::min(inputs, channelCount()); }

	void initialise(const te::PluginInitialisationInfo& info) override
	{
		rate = info.sampleRate;
		startTime = static_cast<double>(edit.state.getProperty("soundscaperRenderStart", 0.0));
		channels = channelCount();
		publishControls();
		reset();
	}
	void deinitialise() override {}
	void reset() override { primed = false; }

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
		auto* buffer = context.destBuffer;
		if (!buffer || buffer->getNumChannels() == 0 || context.bufferNumSamples <= 0 || !context.isPlaying) return;
		const auto blockTime = context.editTime.getStart().inSeconds();
		const auto leading = std::llround((startTime - blockTime) * rate);
		const auto skip = std::clamp(leading, 0LL, static_cast<long long>(context.bufferNumSamples));
		if (skip == context.bufferNumSamples) return;
		const auto increment = publishedFrequency.load(std::memory_order_relaxed) / rate;
		const auto gainDepth = publishedDepth.load(std::memory_order_relaxed) / 200.0;
		const auto shape = publishedWaveform.load(std::memory_order_relaxed);
		const auto phaseControl = publishedPhase.load(std::memory_order_relaxed);
		if (!primed)
		{
			// A converted clip can join an already running graph. Advance
			// its free-running oscillator over the unheard interval.
			auto origin = startTime;
			if (!context.isRendering)
				if (auto* playback = edit.getTransport().getCurrentPlaybackContext())
					if (auto* playhead = playback->getNodePlayHead())
						origin = static_cast<double>(playhead->getPlayoutSyncPosition()) / rate;
			const auto elapsed = std::max(0LL, std::llround((blockTime - origin) * rate) + skip);
			setPhase(phaseControl, static_cast<double>(elapsed) * increment);
			primed = true;
		}
		else if (phaseControl != appliedPhase)
			setPhase(phaseControl, 0.0);
		soundscaper_tracktion_tremolo(&phase, increment, gainDepth, shape, buffer->getArrayOfWritePointers(),
			static_cast<std::size_t>(std::min(channels, buffer->getNumChannels())),
			static_cast<std::size_t>(context.bufferStartSample + skip), static_cast<std::size_t>(context.bufferNumSamples - skip));
	}

	void restorePluginStateFromValueTree(const juce::ValueTree& value) override
	{
		te::copyPropertiesToCachedValues(value, frequency, depth, phaseDegrees, waveform);
		publishControls();
	}

	bool setControl(const juce::String& control, double value)
	{
		if (control == "frequency" && value >= .001 && value <= 1000.0) frequency = value;
		else if (control == "depth" && value >= 0.0 && value <= 100.0) depth = value;
		else if (control == "phase" && value >= -180.0 && value <= 180.0) phaseDegrees = value;
		else if (control == "waveform" && value >= 0.0 && value <= 4.0 && value == std::floor(value)) waveform = static_cast<int>(value);
		else return false;
		publishControls();
		return true;
	}

private:
	void publishControls()
	{
		publishedFrequency.store(bounded(frequency, 4.0, .001, 1000.0), std::memory_order_relaxed);
		publishedDepth.store(bounded(depth, 40.0, 0.0, 100.0), std::memory_order_relaxed);
		publishedPhase.store(bounded(phaseDegrees, 0.0, -180.0, 180.0), std::memory_order_relaxed);
		publishedWaveform.store(static_cast<std::uint32_t>(std::clamp(waveform.get(), 0, 4)), std::memory_order_relaxed);
	}

	void setPhase(double degrees, double elapsedCycles)
	{
		appliedPhase = degrees;
		const auto cycles = degrees / 360.0 + elapsedCycles;
		phase = cycles - std::floor(cycles);
	}

	int channelCount() const
	{
		return std::clamp(static_cast<int>(state.getProperty("soundscaperTremoloChannels", 2)), 1, 32);
	}

	static double bounded(double value, double fallback, double minimum, double maximum)
	{
		return std::isfinite(value) ? std::clamp(value, minimum, maximum) : fallback;
	}

	juce::CachedValue<double> frequency, depth, phaseDegrees;
	juce::CachedValue<int> waveform;
	std::atomic<double> publishedFrequency { 4.0 }, publishedDepth { 40.0 }, publishedPhase { 0.0 };
	std::atomic<std::uint32_t> publishedWaveform { 0 };
	double rate = 48'000.0, startTime = 0.0;
	double appliedPhase = 0.0, phase = 0.0;
	bool primed = false;
	int channels = 2;
};
}

void registerTremoloPlugin(te::Engine& engine)
{
	engine.getPluginManager().createBuiltInType<TremoloPlugin>();
}

void Session::setRackControl(std::uint64_t pluginId, const juce::String& control, double value)
{
	const auto plugin = state->edit->getPluginCache().getPluginFor(te::EditItemID::fromRawID(pluginId));
	if (auto* tremolo = dynamic_cast<TremoloPlugin*>(plugin.get()); tremolo && tremolo->setControl(control, value))
		return;
	if (auto* echo = dynamic_cast<te::DelayPlugin*>(plugin.get()); echo && control == "decay"
		&& value >= 0.0 && value <= .999 && echo->setSoundscaperEchoDecay(value))
		return;
	throw std::invalid_argument("The Tracktion rack control is unavailable or out of range");
}
}
