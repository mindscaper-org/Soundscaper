// SPDX-License-Identifier: AGPL-3.0-only

constexpr int isolatedEffectBlockSize = 128;
// Match the professional scan bound before allocating Tracktion compensation buffers.
constexpr int maximumLatencyFrames = 1'048'576;
const juce::Identifier formatProperty("soundscaperEffectFormat");
const juce::Identifier stableIdProperty("soundscaperEffectStableId");
const juce::Identifier digestProperty("soundscaperEffectSha256");
const juce::Identifier stateDigestProperty("soundscaperEffectStateSha256");

bool isSha256(const std::string& digest)
{
	return digest.size() == 64 && digest.find_first_not_of("0123456789abcdef") == std::string::npos;
}

void validateIdentity(const OfflineEffectIdentity& effect)
{
	constexpr std::array<std::string_view, 6> formats{"clap", "vst3", "vst2", "au", "ladspa", "lv2"};
	if (std::ranges::find(formats, effect.format) == formats.end() || effect.stableId.empty()
	    || effect.stableId.size() > 512 || effect.stableId.find('\0') != std::string::npos
	    || !isSha256(effect.sha256) || (!effect.stateSha256.empty() && !isSha256(effect.stateSha256)))
		throw std::invalid_argument("The Tracktion effect installation identity is invalid");
}

class OfflineEffectPlugin : public te::Plugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperOfflineEffect";
	explicit OfflineEffectPlugin(te::PluginCreationInfo info) : Plugin(info) {}
	~OfflineEffectPlugin() override { notifyListenersOfDeletion(); }

	juce::String getName() const override { return state[stableIdProperty].toString(); }
	juce::String getPluginType() override { return xmlTypeName; }
	juce::String getSelectableDescription() override { return getName(); }
	BusLayout getBusses() const override { return BusLayout::singleStereoInOut(); }
	void initialise(const te::PluginInitialisationInfo&) override {}
	void deinitialise() override {}
	double getLatencySeconds() override
	{
#if ! JUCE_WASM
		if (playback) return playback->latencySeconds();
#endif
		return latencySeconds;
	}

	OfflineEffectIdentity identity() const
	{
		return {state[formatProperty].toString().toStdString(), state[stableIdProperty].toString().toStdString(),
		        state[digestProperty].toString().toStdString(), state[stateDigestProperty].toString().toStdString()};
	}

	std::unique_ptr<OfflineEffectInstance> open(OfflineEffectHost& host, int sampleRate) const
	{
		auto opened = openOn(host, sampleRate);
		if (!opened) throw std::invalid_argument("The selected isolated Tracktion effect is unavailable");
		const auto latency = opened->latencyFrames();
		if (latency < 0 || latency > maximumLatencyFrames)
			throw std::invalid_argument("The isolated Tracktion effect returned invalid latency");
		return opened;
	}

	void bind(OfflineEffectHost& host, int sampleRate, std::atomic_bool& renderFailed)
	{
		auto opened = open(host, sampleRate);
		latencySeconds = static_cast<double>(opened->latencyFrames()) / sampleRate;
		failed = &renderFailed;
		instance = std::move(opened);
	}

	void release()
	{
		instance.reset();
		failed = nullptr;
		latencySeconds = 0.0;
	}

	void applyToBuffer(const te::PluginRenderContext& context) override
	{
#if ! JUCE_WASM
		if (!context.isRendering && playback)
		{
			auto* buffer = context.destBuffer;
			if (!buffer || context.bufferNumSamples == 0) return;
			const auto start = context.bufferStartSample;
			const auto count = context.bufferNumSamples;
			if (context.isPlaying && buffer->getNumChannels() == channelCount())
				playback->process(buffer->getWritePointer(0, start), buffer->getWritePointer(channelCount() - 1, start), count);
			else buffer->clear(start, count);
			return;
		}
#endif
		if (!context.isRendering || !instance || failed->load()) return;
		auto* buffer = context.destBuffer;
		if (!buffer || context.bufferNumSamples == 0) return;
		if (buffer->getNumChannels() != channelCount())
		{
			failed->store(true);
			return;
		}
		try
		{
			for (int offset = 0; offset < context.bufferNumSamples; offset += isolatedEffectBlockSize)
			{
				const auto start = context.bufferStartSample + offset;
				const auto count = static_cast<std::size_t>(std::min(isolatedEffectBlockSize, context.bufferNumSamples - offset));
				std::span<float> left(buffer->getWritePointer(0, start), count);
				std::span<float> right(buffer->getWritePointer(channelCount() - 1, start), count);
				const auto finite = [](float sample) { return std::isfinite(sample); };
				if (!instance->process(left, right) || !std::ranges::all_of(left, finite) || !std::ranges::all_of(right, finite))
				{
					failed->store(true);
					return;
				}
			}
		}
		catch (...)
		{
			failed->store(true);
		}
	}

#if ! JUCE_WASM
	std::unique_ptr<PlaybackEffectProcessor> playback;
#endif

protected:
	virtual int channelCount() const { return 2; }
	virtual std::unique_ptr<OfflineEffectInstance> openOn(OfflineEffectHost& host, int sampleRate) const
	{
		const auto key = identity();
		validateIdentity(key);
		return host.openStereo(key, sampleRate, isolatedEffectBlockSize);
	}

private:
	std::unique_ptr<OfflineEffectInstance> instance;
	std::atomic_bool* failed = nullptr;
	double latencySeconds = 0.0;
};

class AiDenoisePlugin final : public OfflineEffectPlugin
{
public:
	static constexpr const char* xmlTypeName = "soundscaperAiDenoise";
	explicit AiDenoisePlugin(te::PluginCreationInfo info) : OfflineEffectPlugin(info),
		channels(static_cast<int>(state.getProperty("soundscaperDenoiseChannels", 0)))
	{
		if (channels != 1 && channels != 2) throw std::invalid_argument("AI denoising requires mono or stereo audio");
	}

	juce::String getName() const override { return "AI denoising (DPDFNet2)"; }
	juce::String getPluginType() override { return xmlTypeName; }
	BusLayout getBusses() const override
	{
		const auto layout = te::ChannelConfiguration::discreteChannels(channels);
		return BusLayout::singleInOut(layout, layout);
	}
	int getNumOutputChannelsGivenInputs(int) override { return channels; }

protected:
	int channelCount() const override { return channels; }
	std::unique_ptr<OfflineEffectInstance> openOn(OfflineEffectHost& host, int rate) const override
	{
		auto effect = host.openAiDenoise(channels, rate, isolatedEffectBlockSize);
		if (!effect) throw std::invalid_argument("AI denoising is unavailable. Install DPDFNet2 in Model Manager.");
		return effect;
	}

private:
	const int channels;
};
