// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "dsp/bass_treble.h"
#include "peer_rack_controls.h"
#include "session_rack_settings.h"

#include <algorithm>
#include <cmath>

namespace soundscaper::tracktion_backend
{
bool updateNoiseGatePlugin(te::Plugin&, const juce::DynamicObject&);

namespace
{
class BassTreblePlugin final : public te::Plugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperBassTreble";

	explicit BassTreblePlugin(te::PluginCreationInfo info) : Plugin(info) { restorePluginStateFromValueTree(state); }
	~BassTreblePlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return "Bass and Treble"; }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }

	BusLayout getBusses() const override
	{
		const auto channels = te::ChannelConfiguration::discreteChannels(width());
		return BusLayout::singleInOut(channels, channels);
	}
	int getNumOutputChannelsGivenInputs(int) override { return width(); }

	void initialise(const te::PluginInitialisationInfo& info) override
	{
		channels = width();
		rate = info.sampleRate;
		startTime = static_cast<double>(edit.state.getProperty("soundscaperRenderStart", 0.0));
		configure(settings.initialise());
	}
	void deinitialise() override {}
	void reset() override { soundscaper_tracktion_reset_bass_treble(&processor); }

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
		auto* buffer = context.destBuffer;
		if (!buffer || buffer->getNumChannels() == 0 || context.bufferNumSamples <= 0 || !context.isPlaying) return;
		const auto leading = std::llround((startTime - context.editTime.getStart().inSeconds()) * rate);
		const auto skip = std::clamp(leading, 0LL, static_cast<long long>(context.bufferNumSamples));
		if (skip == context.bufferNumSamples) return;
		if (const auto values = settings.take()) configure(*values);
		soundscaper_tracktion_bass_treble(&processor, buffer->getArrayOfWritePointers(),
			static_cast<std::size_t>(std::min(channels, buffer->getNumChannels())),
			static_cast<std::size_t>(context.bufferStartSample + skip), static_cast<std::size_t>(context.bufferNumSamples - skip));
	}

	void restorePluginStateFromValueTree(const juce::ValueTree& value) override { settings.store(readSettings(value)); }

	void update(const juce::DynamicObject& request)
	{
		if (request.getProperties().size() != 3) throw std::invalid_argument("The Tracktion Bass and Treble settings are malformed");
		settings.store(readSettings(request));
	}

private:
	struct Settings
	{
		double bass = 0, treble = 0, volume = 0;
		bool operator==(const Settings&) const = default;
	};

	template <typename Source>
	static Settings readSettings(const Source& value)
	{
		return { rackSetting(value, "bassDb", -30, 30), rackSetting(value, "trebleDb", -30, 30),
			rackSetting(value, "volumeDb", -30, 30) };
	}

	void configure(const Settings& values)
	{
		soundscaper_tracktion_prepare_bass_treble(&processor, rate, values.bass, values.treble, values.volume);
	}

	int width() const { return std::clamp(static_cast<int>(state.getProperty("soundscaperToneChannels", 2)), 1, 32); }

	RackSettingsMailbox<Settings> settings;
	BassTrebleState processor {};
	double rate = 48'000, startTime = 0;
	int channels = 2;
};
}

void registerBassTreblePlugin(te::Engine& engine)
{
	engine.getPluginManager().createBuiltInType<BassTreblePlugin>();
}

juce::var dispatchRackEffectSettings(Session& session, const juce::DynamicObject& request)
{
	using namespace peer_request;
	requireFields(request, { "rackId", "effectType", "settings" });
	const auto id = text(request, "rackId", 64);
	const auto type = text(request, "effectType", 20);
	const auto* settings = request.getProperty("settings").getDynamicObject();
	if (id.length() != 64 || !id.containsOnly("abcdef0123456789") || !settings
		|| (type != "noise-gate" && type != "audacity-bass-treble"))
		throw std::invalid_argument("The Tracktion rack settings are invalid");
	for (auto* plugin : te::getAllPlugins(*session.state->edit, false))
	{
		if (!plugin || plugin->state.getProperty("soundscaperRackId").toString() != id) continue;
		if (type == "noise-gate" && updateNoiseGatePlugin(*plugin, *settings)) return peer_reply::transportView(session);
		if (type == "audacity-bass-treble")
		{
			if (auto* tone = dynamic_cast<BassTreblePlugin*>(plugin))
			{
				tone->update(*settings);
				return peer_reply::transportView(session);
			}
		}
		break;
	}
	throw std::invalid_argument("The Tracktion rack insert is unavailable");
}
}
