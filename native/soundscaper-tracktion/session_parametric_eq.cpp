// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "session_eq_spectrum.h"
#include "peer_rack_controls.h"
#include "parametric_eq_processor.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <stdexcept>

namespace soundscaper::tracktion_backend
{
namespace
{
struct EqBand
{
	juce::int64 slot = 0;
	int shape = 0, slope = 12;
	double frequency = 1000, gain = 0, q = 1;
	bool active = false;
	bool operator==(const EqBand&) const = default;
};

struct EqSettings
{
	std::array<EqBand, peq::kMaximumBands> bands;
	int count = 0;
	double outputGain = 0;
	bool operator==(const EqSettings&) const = default;

	bool sameTopology(const EqSettings& other) const
	{
		return count == other.count && std::equal(bands.begin(), bands.begin() + count, other.bands.begin(),
			[](const EqBand& a, const EqBand& b) { return a.slot == b.slot && a.shape == b.shape && a.slope == b.slope; });
	}
};

using BandSlots = std::array<juce::String, peq::kMaximumBands>;

double requireNumber(const juce::DynamicObject& object, const char* field, double low, double high)
{
	const auto& value = object.getProperty(field);
	const auto number = static_cast<double>(value);
	if ((!value.isDouble() && !value.isInt() && !value.isInt64()) || !std::isfinite(number) || number < low || number > high)
		throw std::invalid_argument("The Tracktion EQ setting is out of range");
	return number;
}

EqSettings readEqSettings(const juce::var& value, BandSlots& slots)
{
	auto* packet = value.getDynamicObject();
	if (!packet || packet->getProperties().size() != 2) throw std::invalid_argument("The Tracktion EQ settings are invalid");
	const auto* bands = packet->getProperty("bands").getArray();
	if (!bands || bands->size() > peq::kMaximumBands) throw std::invalid_argument("The Tracktion EQ band count is invalid");
	EqSettings settings;
	settings.count = bands->size();
	settings.outputGain = requireNumber(*packet, "outputGain", -24, 24);
	for (int index = 0; index < settings.count; ++index)
	{
		auto* band = (*bands)[index].getDynamicObject();
		if (!band || band->getProperties().size() != 7 || !band->getProperty("active").isBool())
			throw std::invalid_argument("The Tracktion EQ band is invalid");
		auto& slot = slots[static_cast<size_t>(index)];
		slot = peer_request::text(*band, "slot", 160);
		const auto shape = peer_request::boundedInteger(*band, "shape");
		const auto slope = peer_request::boundedInteger(*band, "slope");
		if (shape > PEQ_BAND_NOTCH || (slope != 12 && slope != 24 && slope != 36 && slope != 48)
			|| std::find(slots.begin(), slots.begin() + index, slot) != slots.begin() + index)
			throw std::invalid_argument("The Tracktion EQ band shape or identity is invalid");
		settings.bands[static_cast<size_t>(index)] = { slot.hashCode64(), static_cast<int>(shape), static_cast<int>(slope),
			requireNumber(*band, "frequency", 10, 24000), requireNumber(*band, "gain", -24, 24), requireNumber(*band, "q", .1, 30),
			static_cast<bool>(band->getProperty("active")) };
	}
	return settings;
}

class ParametricEqPlugin final : public te::Plugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperParametricEq";

	explicit ParametricEqPlugin(te::PluginCreationInfo info) : Plugin(info) { readState(); }
	~ParametricEqPlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return "Parametric EQ"; }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }
	BusLayout getBusses() const override
	{
		const auto layout = te::ChannelConfiguration::discreteChannels(channelCount());
		return BusLayout::singleInOut(layout, layout);
	}
	int getNumOutputChannelsGivenInputs(int inputs) override { return std::min(inputs, channelCount()); }

	void initialise(const te::PluginInitialisationInfo& info) override
	{
		rate = info.sampleRate;
		spectrumRate.store(static_cast<int>(std::lround(rate)), std::memory_order_relaxed);
		startTime = static_cast<double>(edit.state.getProperty("soundscaperRenderStart", 0.0));
		const juce::SpinLock::ScopedLockType lock(settingsLock);
		applied = pending;
		configured = processor.initialize(static_cast<int>(std::lround(rate)), channelCount()) == PEQ_OK
			&& configure(applied, PEQ_COMMIT_IMMEDIATE);
		hasPending.store(false);
	}

	void deinitialise() override {}
	void reset() override
	{
		processor.reset();
		forceApply = true;
		const juce::SpinLock::ScopedTryLockType lock(spectrumLock);
		if (lock.isLocked() && spectrum) spectrum->reset();
	}

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
		auto* buffer = context.destBuffer;
		if (!configured || !buffer || buffer->getNumChannels() == 0 || context.bufferNumSamples <= 0 || !context.isPlaying) return;
		const auto leading = std::llround((startTime - context.editTime.getStart().inSeconds()) * rate);
		const auto skip = static_cast<int>(std::clamp(leading, 0LL, static_cast<long long>(context.bufferNumSamples)));
		const auto width = std::min(processor.channelCount(), buffer->getNumChannels());
		auto* output = buffer->getArrayOfWritePointers();
		applyPending();
		const juce::SpinLock::ScopedTryLockType capture(spectrumLock);
		for (int offset = skip; offset < context.bufferNumSamples;)
		{
			const auto frames = std::min(peq::kMaximumBlockSize, context.bufferNumSamples - offset);
			const auto first = context.bufferStartSample + offset;
			const auto watching = capture.isLocked() && spectrum && spectrumFramesRemaining > 0;
			if (watching) spectrum->capture(*buffer, width, first, frames, false);
			if (processor.process(output, output, first, frames, width) != frames)
				for (int channel = 0; channel < width; ++channel)
					buffer->clear(channel, first, frames);
			if (watching)
			{
				spectrum->capture(*buffer, width, first, frames, true);
				spectrumFramesRemaining -= frames;
			}
			offset += frames;
		}
	}

	void restorePluginStateFromValueTree(const juce::ValueTree& value) override
	{
		if (state != value) state.copyPropertiesAndChildrenFrom(value, nullptr);
		readState();
	}

	void setSettings(const juce::var& value, bool immediate)
	{
		BandSlots names;
		authored = readEqSettings(value, names);
		slots = std::move(names);
		if (!auditioned.isEmpty() && std::find(slots.begin(), slots.begin() + authored.count, auditioned) == slots.begin() + authored.count)
			auditioned.clear();
		publish(immediate);
	}

	void audition(const juce::String& slot)
	{
		if (slot.isNotEmpty() && std::find(slots.begin(), slots.begin() + authored.count, slot) == slots.begin() + authored.count)
			throw std::invalid_argument("The Tracktion EQ audition band is absent");
		auditioned = slot;
		publish(false);
	}

	juce::var readSpectrum()
	{
		const auto width = channelCount();
		const auto sampleRate = spectrumRate.load(std::memory_order_relaxed);
		if (!spectrumSnapshot)
			spectrumSnapshot = std::make_unique<juce::AudioBuffer<float>>(width * 2, EqSpectrum::size);
		int copied = 0;
		{
			const juce::SpinLock::ScopedLockType lock(spectrumLock);
			if (!spectrum) spectrum = std::make_unique<EqSpectrum>(width);
			spectrumFramesRemaining = sampleRate;
			copied = spectrum->copyTo(*spectrumSnapshot);
		}
		if (copied == 0) return {};
		return peer_reply::record({{ "sampleRate", sampleRate },
			{ "bins", encodeEqSpectrum(*spectrumSnapshot, copied) }});
	}

private:
	int channelCount() const
	{
		return std::clamp(static_cast<int>(state.getProperty("soundscaperEqChannels", 2)), 1, peq::kMaximumChannels);
	}

	void readState()
	{
		authored = {};
		authored.outputGain = static_cast<double>(state.getProperty("outputGain", 0.0));
		for (const auto& band : state)
		{
			if (!band.hasType("PEQBAND") || authored.count == peq::kMaximumBands) continue;
			const auto index = static_cast<size_t>(authored.count++);
			const auto slot = band["slot"].toString();
			slots[index] = slot;
			authored.bands[index] = { slot.hashCode64(), static_cast<int>(band["shape"]), static_cast<int>(band["slope"]),
				static_cast<double>(band["frequency"]), static_cast<double>(band["gain"]), static_cast<double>(band["q"]),
				static_cast<bool>(band["active"]) };
		}
		auditioned.clear();
		publish(true);
	}

	void publish(bool immediate)
	{
		auto desired = authored;
		if (auditioned.isNotEmpty())
		{
			const auto found = std::find(slots.begin(), slots.begin() + authored.count, auditioned);
			desired = {};
			desired.count = 1;
			desired.bands[0] = authored.bands[static_cast<size_t>(found - slots.begin())];
			auto& shape = desired.bands[0].shape;
			shape = shape == PEQ_BAND_LOWSHELF || shape == PEQ_BAND_HIGHPASS ? PEQ_BAND_LOWPASS
				: shape == PEQ_BAND_HIGHSHELF || shape == PEQ_BAND_LOWPASS ? PEQ_BAND_HIGHPASS : PEQ_BAND_AUDITION_BANDPASS;
			desired.bands[0].active = true;
		}
		const juce::SpinLock::ScopedLockType lock(settingsLock);
		if (!immediate && desired == pending) return;
		pending = desired;
		pendingImmediate = immediate;
		hasPending.store(true, std::memory_order_release);
	}

	void applyPending()
	{
		if (!forceApply && (!hasPending.load(std::memory_order_acquire) || processor.isTransitioning())) return;
		EqSettings desired;
		bool immediate;
		{
			const juce::SpinLock::ScopedTryLockType lock(settingsLock);
			if (!lock.isLocked()) return;
			desired = pending;
			immediate = pendingImmediate || forceApply;
			hasPending.store(false, std::memory_order_relaxed);
		}
		const auto mode = immediate ? PEQ_COMMIT_IMMEDIATE : desired.sameTopology(applied) ? PEQ_COMMIT_SMOOTH : PEQ_COMMIT_CROSSFADE;
		if (configure(desired, mode)) applied = desired;
		forceApply = false;
	}

	bool configure(const EqSettings& settings, PeqCommitMode mode)
	{
		if (processor.beginSemanticConfiguration(settings.count, settings.outputGain) != PEQ_OK) return false;
		for (int index = 0; index < settings.count; ++index)
		{
			const auto& band = settings.bands[static_cast<size_t>(index)];
			if (processor.setSemanticBand(index, band.shape, band.slope, band.frequency, band.gain, band.q, band.active ? 1.0 : 0.0) != PEQ_OK)
				return false;
		}
		const auto interval = mode == PEQ_COMMIT_IMMEDIATE ? 0 : static_cast<int>(std::lround(rate * (mode == PEQ_COMMIT_SMOOTH ? .005 : .02)));
		return processor.commitConfiguration(mode, interval) == PEQ_OK;
	}

	peq::Processor processor;
	EqSettings authored, applied, pending;
	BandSlots slots;
	juce::String auditioned;
	juce::SpinLock settingsLock, spectrumLock;
	std::atomic<bool> hasPending { false };
	std::atomic<int> spectrumRate { 48000 };
	std::unique_ptr<EqSpectrum> spectrum;
	std::unique_ptr<juce::AudioBuffer<float>> spectrumSnapshot;
	double rate = 48000.0, startTime = 0.0;
	int spectrumFramesRemaining = 0;
	bool configured = false, pendingImmediate = false, forceApply = false;
};
}

void registerParametricEqPlugin(te::Engine& engine)
{
	engine.getPluginManager().createBuiltInType<ParametricEqPlugin>();
}

juce::var dispatchParametricEq(Session& session, const juce::DynamicObject& request, const juce::String& kind)
{
	using namespace peer_request;
	if (kind == "setParametricEq") requireFields(request, { "eqId", "settings", "immediate" });
	else if (kind == "auditionParametricEqBand") requireFields(request, { "eqId", "bandId" });
	else requireFields(request, { "eqId" });
	const auto id = text(request, "eqId", 64);
	if (id.length() != 64 || !id.containsOnly("abcdef0123456789")) throw std::invalid_argument("The Tracktion EQ handle is invalid");
	for (auto* plugin : te::getAllPlugins(*session.state->edit, false))
	{
		auto* eq = dynamic_cast<ParametricEqPlugin*>(plugin);
		if (!eq || eq->state.getProperty("soundscaperEqId").toString() != id) continue;
		if (kind == "readParametricEqSpectrum") return eq->readSpectrum();
		if (kind == "setParametricEq")
		{
			const auto immediate = request.getProperty("immediate");
			if (!immediate.isBool()) throw std::invalid_argument("The Tracktion EQ transition mode is invalid");
			eq->setSettings(request.getProperty("settings"), static_cast<bool>(immediate));
		}
		else
		{
			const auto& band = request.getProperty("bandId");
			eq->audition(band.isVoid() ? juce::String{} : text(request, "bandId", 160));
		}
		return peer_reply::transportView(session);
	}
	if (kind == "readParametricEqSpectrum") return {};
	throw std::invalid_argument("The Tracktion EQ insert is unavailable");
}
}
