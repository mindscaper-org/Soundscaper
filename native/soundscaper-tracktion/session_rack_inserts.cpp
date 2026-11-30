// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "dsp/audacity_distortion.h"
#include "dsp/audacity_filters.h"
#include "dsp/bass_treble.h"
#include "peer_rack_controls.h"
#include "session_audacity_dynamics.h"
#include "session_auto_duck.h"
#include "session_audacity_reverb.h"
#include "session_band_dynamics.h"
#include "session_rack_settings.h"
#include "session_room_reverb.h"
#include "session_hum_removal.h"
#include "session_click_removal.h"
#include "session_filter_curve_eq.h"
#include "session_graphic_eq.h"
#include "session_saved_compressor.h"
#include "session_saved_limiter.h"
#include "session_vocoder.h"
#include "session_multi_tap_delay.h"
#include "session_noise_reduction.h"
#include "session_auto_tune.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace soundscaper::tracktion_backend
{
bool updateNoiseGatePlugin(te::Plugin&, const juce::DynamicObject&);

namespace
{
template <typename Source>
std::uint32_t integerSetting(const Source& source, const char* field, double low, double high)
{
	const auto value = rackSetting(source, field, low, high);
	if (std::floor(value) != value) throw std::invalid_argument("The Tracktion filter parameter must be an integer");
	return static_cast<std::uint32_t>(value);
}

struct BassTreble
{
	struct Settings
	{
		double bass, treble, volume;
		bool operator==(const Settings&) const = default;
	};
	using State = BassTrebleState;

	static constexpr const char* xmlType = "soundscaperBassTreble";
	static constexpr const char* effectType = "audacity-bass-treble";
	static constexpr const char* name = "Bass and Treble";
	static constexpr const char* channelField = "soundscaperToneChannels";
	static constexpr int fields = 3;
	static constexpr auto reset = soundscaper_tracktion_reset_bass_treble;
	static constexpr auto process = soundscaper_tracktion_bass_treble;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return { rackSetting(value, "bassDb", -30, 30), rackSetting(value, "trebleDb", -30, 30),
			rackSetting(value, "volumeDb", -30, 30) };
	}
	static bool compatible(const Settings&, const Settings&) { return true; }
	static void prepare(State* state, double rate, const Settings* values)
	{
		soundscaper_tracktion_prepare_bass_treble(state, rate, values->bass, values->treble, values->volume);
	}
};

struct ClassicFilter
{
	using Settings = ClassicFilterSettings;
	using State = ClassicFilterState;
	static constexpr const char* xmlType = "soundscaperClassicFilter";
	static constexpr const char* effectType = "audacity-classic-filters";
	static constexpr const char* name = "Classic Filters";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 6;
	static constexpr auto prepare = soundscaper_tracktion_prepare_classic_filter;
	static constexpr auto reset = soundscaper_tracktion_reset_classic_filter;
	static constexpr auto process = soundscaper_tracktion_classic_filter;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return { rackSetting(value, "cutoffHz", 1, 23'999), rackSetting(value, "passbandRippleDb", 0, 100),
			rackSetting(value, "stopbandAttenuationDb", 0, 100), integerSetting(value, "family", 0, 2),
			integerSetting(value, "direction", 0, 1), integerSetting(value, "order", 1, 10) };
	}
	static bool compatible(const Settings& a, const Settings& b)
	{
		return a.family == b.family && a.highpass == b.highpass && a.order == b.order;
	}
};

struct PhaserFilter
{
	using Settings = PhaserSettings;
	using State = PhaserState;
	static constexpr const char* xmlType = "soundscaperAudacityPhaser";
	static constexpr const char* effectType = "audacity-phaser";
	static constexpr const char* name = "Phaser";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 7;
	static constexpr auto prepare = soundscaper_tracktion_prepare_phaser;
	static constexpr auto reset = soundscaper_tracktion_reset_phaser;
	static constexpr auto process = soundscaper_tracktion_phaser;

	template <typename Source>
	static Settings read(const Source& value)
	{
		const auto stages = integerSetting(value, "stages", 2, 24);
		if (stages % 2 != 0) throw std::invalid_argument("The Tracktion Phaser stage count must be even");
		return { rackSetting(value, "frequency", .001, 4), rackSetting(value, "phaseDegrees", 0, 360),
			static_cast<double>(integerSetting(value, "depth", 0, 255)), static_cast<double>(integerSetting(value, "dryWet", 0, 255)),
			static_cast<double>(rackSetting(value, "feedbackPercent", -100, 100)),
			rackSetting(value, "outputGainDb", -30, 30), stages };
	}
	static bool compatible(const Settings& a, const Settings& b) { return a.stages == b.stages; }
};

struct WahwahFilter
{
	using Settings = WahwahSettings;
	using State = WahwahState;
	static constexpr const char* xmlType = "soundscaperWahwah";
	static constexpr const char* effectType = "audacity-wahwah";
	static constexpr const char* name = "Wahwah";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 6;
	static constexpr auto prepare = soundscaper_tracktion_prepare_wahwah;
	static constexpr auto reset = soundscaper_tracktion_reset_wahwah;
	static constexpr auto process = soundscaper_tracktion_wahwah;

	template <typename Source>
	static Settings read(const Source& value)
	{
		return { rackSetting(value, "frequency", .1, 4), rackSetting(value, "phaseDegrees", 0, 360),
			static_cast<double>(integerSetting(value, "depthPercent", 0, 100)), rackSetting(value, "resonance", .1, 10),
			static_cast<double>(integerSetting(value, "frequencyOffsetPercent", 0, 100)), rackSetting(value, "outputGainDb", -30, 30) };
	}
	static bool compatible(const Settings&, const Settings&) { return true; }
};

struct Distortion
{
	struct Settings
	{
		DistortionSettings parameters;
		bool dcBlock;
		DistortionCurve curve;
		bool operator==(const Settings& other) const { return parameters == other.parameters && dcBlock == other.dcBlock; }
	};
	struct State
	{
		DistortionCurve curve;
		std::array<DistortionDcHistory, 32> history;
		std::vector<float> rings;
		std::size_t window;
	};

	static constexpr const char* xmlType = "soundscaperDistortion";
	static constexpr const char* effectType = "audacity-distortion";
	static constexpr const char* name = "Distortion";
	static constexpr const char* channelField = "soundscaperFilterChannels";
	static constexpr int fields = 7;

	template <typename Source>
	static Settings read(const Source& value)
	{
		Settings settings { { rackSetting(value, "thresholdDb", -100, 0), rackSetting(value, "noiseFloorDb", -80, -20),
			rackSetting(value, "parameter1", 0, 100), rackSetting(value, "parameter2", 0, 100),
			integerSetting(value, "mode", 0, 10), integerSetting(value, "repeats", 0, 5) },
			integerSetting(value, "dcBlock", 0, 1) == 1, {} };
		soundscaper_tracktion_prepare_distortion(&settings.curve, &settings.parameters);
		return settings;
	}
	static bool compatible(const Settings& a, const Settings& b)
	{
		return a.dcBlock == b.dcBlock && a.parameters.mode == b.parameters.mode;
	}
	static void allocate(State& state, double rate, int width, const Settings& values)
	{
		state.window = values.dcBlock ? static_cast<std::size_t>(std::max(1.0, std::floor(rate / 20))) : 0;
		state.rings.resize(state.window * static_cast<std::size_t>(width));
	}
	static void prepare(State* state, double, const Settings* values) { state->curve = values->curve; }
	static void reset(State* state) { state->history.fill({}); }
	static void process(State* state, float* const* channels, std::size_t width, std::size_t start, std::size_t frames)
	{
		soundscaper_tracktion_distortion(&state->curve, channels, width, start, frames,
			state->history.data(), state->rings.data(), state->window);
	}
};

class RackInsertBase : public te::Plugin
{
public:
	using Plugin::Plugin;
	virtual bool update(const juce::String& type, const juce::DynamicObject&) = 0;
	virtual juce::var readDynamics() = 0;
};

template <typename Filter>
class RackInsertPlugin final : public RackInsertBase
{
	static constexpr bool acceptsDetector = requires { Filter::processKeyed; };

public:
	static constexpr auto xmlTypeName = Filter::xmlType;

	explicit RackInsertPlugin(te::PluginCreationInfo info) : RackInsertBase(info)
	{
		if constexpr (requires { Filter::latency(rate, authored); })
			rate = static_cast<double>(edit.state.getProperty("soundscaperProjectSampleRate", rate));
		restorePluginStateFromValueTree(state);
	}
	~RackInsertPlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return Filter::name; }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }
	BusLayout getBusses() const override
	{
		const auto layout = te::ChannelConfiguration::discreteChannels(width());
		return BusLayout::singleInOut(layout, layout);
	}
	int getNumOutputChannelsGivenInputs(int) override { return width(); }
	bool canSidechain() override { return acceptsDetector; }
	double getLatencySeconds() override
	{
		if constexpr (requires { Filter::latency(rate, authored); }) return Filter::latency(rate, authored);
		return 0.0;
	}

	void initialise(const te::PluginInitialisationInfo& info) override
	{
		channels = width();
		if constexpr (acceptsDetector) keyed = getSidechainSourceID().isValid();
		rate = info.sampleRate;
		startTime = static_cast<double>(edit.state.getProperty("soundscaperRenderStart", 0.0));
		const auto values = settings.initialise();
		if constexpr (requires { Filter::allocate(processor, rate, channels, values); })
			Filter::allocate(processor, rate, channels, values);
		if constexpr (requires { Filter::readCurves(processor, state); }) Filter::readCurves(processor, state);
		Filter::prepare(&processor, rate, &values);
		reset();
	}
	void deinitialise() override {}
	void reset() override { Filter::reset(&processor); }

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
		auto* buffer = context.destBuffer;
		if (!buffer || buffer->getNumChannels() == 0 || context.bufferNumSamples <= 0 || !context.isPlaying) return;
		const auto leading = std::llround((startTime - context.editTime.getStart().inSeconds()) * rate);
		const auto skip = std::clamp(leading, 0LL, static_cast<long long>(context.bufferNumSamples));
		if (skip == context.bufferNumSamples) return;
		if constexpr (requires { Filter::applyPending(processor); }) Filter::applyPending(processor);
		else if (const auto values = settings.take()) Filter::prepare(&processor, rate, &*values);
		const auto planes = buffer->getArrayOfWritePointers();
		const auto programme = static_cast<std::size_t>(std::min(channels, buffer->getNumChannels()));
		const auto start = static_cast<std::size_t>(context.bufferStartSample + skip);
		const auto frames = static_cast<std::size_t>(context.bufferNumSamples - skip);
		if constexpr (acceptsDetector)
		{
			const auto* detector = keyed ? planes + programme : planes;
			const auto width = keyed ? static_cast<std::size_t>(buffer->getNumChannels()) - programme : programme;
			Filter::processKeyed(&processor, planes, programme, detector, width, start, frames);
		}
		else if constexpr (requires { Filter::processOnInputTimeline(&processor, planes, programme, start, frames, startTime, rate); })
			Filter::processOnInputTimeline(&processor, planes, programme, start, frames,
				context.editTime.getStart().inSeconds() - context.soundscaperInputLatency.inSeconds() + static_cast<double>(skip) / rate, rate);
		else if constexpr (requires { Filter::processOnTimeline(&processor, planes, programme, start, frames, startTime, rate); })
			Filter::processOnTimeline(&processor, planes, programme, start, frames,
				context.editTime.getStart().inSeconds() + static_cast<double>(skip) / rate, rate);
		else Filter::process(&processor, planes, programme, start, frames);
	}

	void restorePluginStateFromValueTree(const juce::ValueTree& value) override
	{
		authored = Filter::read(value);
		settings.store(authored);
	}

	bool update(const juce::String& type, const juce::DynamicObject& request) override
	{
		if (type != Filter::effectType) return false;
		if constexpr (requires { Filter::fields; })
			if (request.getProperties().size() != Filter::fields) throw std::invalid_argument("The Tracktion rack settings are malformed");
		const auto next = [&] {
			if constexpr (requires { Filter::read(request, authored); }) return Filter::read(request, authored);
			else return Filter::read(request);
		}();
		const auto compatible = [&] {
			if constexpr (requires { Filter::compatible(authored, next, rate); }) return Filter::compatible(authored, next, rate);
			else return Filter::compatible(authored, next);
		};
		if (!compatible()) throw std::invalid_argument("Changing filter topology requires a new playback graph");
		if constexpr (requires { Filter::publish(processor, rate, next); }) Filter::publish(processor, rate, next);
		settings.store(next);
		return true;
	}

	juce::var readDynamics() override
	{
		if constexpr (requires { Filter::analysis(processor); }) return Filter::analysis(processor);
		return {};
	}

	void setControlPreview(std::size_t index, std::optional<float> value)
		requires requires (typename Filter::State& target) { Filter::preview(target, index, value); }
	{
		Filter::preview(processor, index, value);
	}

private:
	int width() const { return std::clamp(static_cast<int>(state.getProperty(Filter::channelField, 2)), 1, 32); }

	typename Filter::Settings authored {};
	RackSettingsMailbox<typename Filter::Settings> settings;
	typename Filter::State processor {};
	double rate = 48'000, startTime = 0;
	int channels = 2;
	bool keyed = false;
};

te::Plugin* findRackInsert(te::Edit& edit, const juce::DynamicObject& request)
{
	const auto id = peer_request::text(request, "rackId", 64);
	if (id.length() != 64 || !id.containsOnly("abcdef0123456789"))
		throw std::invalid_argument("The Tracktion rack ID is invalid");
	for (auto* plugin : te::getAllPlugins(edit, false))
		if (plugin && plugin->state.getProperty("soundscaperRackId").toString() == id) return plugin;
	return nullptr;
}
}

void registerRackInsertPlugins(te::Engine& engine)
{
	auto& plugins = engine.getPluginManager();
	plugins.createBuiltInType<RackInsertPlugin<BassTreble>>();
	plugins.createBuiltInType<RackInsertPlugin<ClassicFilter>>();
	plugins.createBuiltInType<RackInsertPlugin<PhaserFilter>>();
	plugins.createBuiltInType<RackInsertPlugin<WahwahFilter>>();
	plugins.createBuiltInType<RackInsertPlugin<Distortion>>();
	plugins.createBuiltInType<RackInsertPlugin<DeesserInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<MultibandInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<AudacityCompressorInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<AudacityLimiterInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<AutoDuckInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<AudacityReverbInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<RoomReverbInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<VocoderInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<MultiTapDelayInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<NoiseReductionInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<AutoTuneInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<HumRemovalInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<ClickRemovalInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<FilterCurveEqInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<GraphicEqInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<SavedCompressorInsert>>();
	plugins.createBuiltInType<RackInsertPlugin<SavedLimiterInsert>>();
}

juce::var dispatchRackEffectSettings(Session& session, const juce::DynamicObject& request)
{
	using namespace peer_request;
	requireFields(request, { "rackId", "effectType", "settings" });
	const auto type = text(request, "effectType", 24);
	const auto* settings = request.getProperty("settings").getDynamicObject();
	if (!settings) throw std::invalid_argument("The Tracktion rack settings are invalid");
	if (auto* plugin = findRackInsert(*session.state->edit, request))
	{
		if (type == "noise-gate" && updateNoiseGatePlugin(*plugin, *settings)) return peer_reply::transportView(session);
		if (auto* filter = dynamic_cast<RackInsertBase*>(plugin); filter && filter->update(type, *settings))
			return peer_reply::transportView(session);
	}
	throw std::invalid_argument("The Tracktion rack insert is unavailable");
}

juce::var dispatchSavedCompressorPreview(Session& session, const juce::DynamicObject& request)
{
	using namespace peer_request;
	requireFields(request, { "rackId", "control", "value" });
	auto* plugin = dynamic_cast<RackInsertPlugin<SavedCompressorInsert>*>(findRackInsert(*session.state->edit, request));
	if (!plugin) throw std::invalid_argument("The Soundscaper Compressor is unavailable");
	const auto name = text(request, "control", 9);
	const auto& controls = SavedCompressorInsert::controls;
	const auto found = std::find_if(controls.begin(), controls.end(), [&](const auto& control) { return name == control.name; });
	if (found == controls.end()) throw std::invalid_argument("The Soundscaper Compressor control is invalid");
	const auto preview = request.getProperty("value").isVoid() ? std::nullopt
		: std::optional{static_cast<float>(rackSetting(request, "value", found->minimum, found->maximum))};
	plugin->setControlPreview(static_cast<std::size_t>(found - controls.begin()), preview);
	return peer_reply::transportView(session);
}

juce::var dispatchRackDynamicsAnalysis(Session& session, const juce::DynamicObject& request)
{
	peer_request::requireFields(request, { "rackId" });
	auto* insert = dynamic_cast<RackInsertBase*>(findRackInsert(*session.state->edit, request));
	return session.isPlaying() && insert && insert->isEnabled() ? insert->readDynamics() : juce::var {};
}
}
