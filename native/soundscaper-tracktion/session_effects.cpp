// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <set>
#include <stdexcept>

#include "tracktion-split-stretch.inc"

#if ! JUCE_WASM
#include "playback_effect_queue.h"
#endif

namespace soundscaper::tracktion_backend
{
namespace
{
constexpr int isolatedEffectBlockSize = 128;
constexpr int nativeRenderBlockSize = 1024;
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

class OfflineEffectPlugin final : public te::Plugin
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
		const auto key = identity();
		validateIdentity(key);
		auto opened = host.openStereo(key, sampleRate, isolatedEffectBlockSize);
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
			if (context.isPlaying && buffer->getNumChannels() == 2)
				playback->process(buffer->getWritePointer(0, start), buffer->getWritePointer(1, start), count);
			else buffer->clear(start, count);
			return;
		}
#endif
		if (!context.isRendering || !instance || failed->load()) return;
		auto* buffer = context.destBuffer;
		if (!buffer || context.bufferNumSamples == 0) return;
		if (buffer->getNumChannels() != 2)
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
				std::span<float> right(buffer->getWritePointer(1, start), count);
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

private:
	std::unique_ptr<OfflineEffectInstance> instance;
	std::atomic_bool* failed = nullptr;
	double latencySeconds = 0.0;
};

class RenderBindings
{
public:
	~RenderBindings()
	{
		for (auto* effect : effects) effect->release();
	}

	void attach(te::Edit& edit, OfflineEffectHost* host, int rate)
	{
		for (auto* plugin : te::getAllPlugins(edit, false))
			if (auto* effect = dynamic_cast<OfflineEffectPlugin*>(plugin); effect && effect->isEnabled())
			{
				if (!host) throw std::invalid_argument("The Tracktion render requires its isolated effects");
				effects.push_back(effect);
				effect->bind(*host, rate, failed);
			}
	}

	int renderBlockSize() const noexcept
	{
		return effects.empty() ? nativeRenderBlockSize : isolatedEffectBlockSize;
	}

	std::atomic_bool failed{false};

private:
	std::vector<OfflineEffectPlugin*> effects;
};

bool isCompleteWav(const juce::File& file, int sampleRate, Frame frames, int bitDepth)
{
	auto input = file.createInputStream();
	if (!input) return false;
	juce::WavAudioFormat format;
	const std::unique_ptr<juce::AudioFormatReader> reader(format.createReaderFor(input.release(), true));
	return reader && reader->sampleRate == sampleRate && reader->numChannels == 2
		&& reader->bitsPerSample == bitDepth && reader->usesFloatingPointData == (bitDepth == 32)
		&& reader->lengthInSamples == frames;
}

bool stretchRenderMix(te::Engine& engine, const juce::File& source, const juce::File& destination,
                      int sampleRate, Frame outputFrames, double playbackRate, const std::atomic_bool* cancelled)
{
	const std::unique_ptr<juce::AudioFormatReader> reader(te::AudioFileUtils::createReaderFor(engine, source));
	if (!reader) return false;
	constexpr auto block = 1024;
	constexpr auto maxInput = 2 * block + 1;
	te::TimeStretcher stretch;
	stretch.initialise(sampleRate, block, 2, te::TimeStretcher::signalsmithDefault, {}, false);
	if (!stretch.setSpeedAndPitch(static_cast<float>(1.0 / playbackRate), 0.0f)) return false;
	int inputLatency = 0;
	const auto preroll = stretch.getPrerollFrames(maxInput, &inputLatency);
	if (preroll <= inputLatency) return false;

	juce::AudioBuffer<float> input(2, std::max(preroll, maxInput)), output(2, block);
	input.clear();
	if (!reader->read(&input, inputLatency, preroll - inputLatency, 0, true, true)) return false;
	stretch.preroll(input.getArrayOfReadPointers(), preroll);
	const auto initialRead = preroll - inputLatency;
	te::AudioFileWriter writer(te::AudioFile(engine, destination), engine.getAudioFileFormatManager().getWavFormat(),
	                           2, sampleRate, 32, {}, 0);
	if (!writer.isOpen()) return false;
	Frame consumed = 0;
	for (Frame frame = 0; frame < outputFrames; frame += block)
	{
		if (cancelled && cancelled->load()) return false;
		// Map cumulative frames to the source clock so rounding never drifts across blocks.
		const Frame next = std::llround((frame + block) * playbackRate);
		const auto count = static_cast<int>(next - consumed);
		if (!reader->read(&input, 0, count, initialRead + consumed, true, true)
		    || stretch.processData(input.getArrayOfReadPointers(), count, output.getArrayOfWritePointers()) != block
		    || !writer.appendBuffer(output, static_cast<int>(std::min<Frame>(block, outputFrames - frame))))
			return false;
		consumed = next;
	}
	return true;
}

void restrictRenderClipInput(te::Edit& edit, int sampleRate, std::optional<Frame> start, Frame end)
{
	const auto position = [sampleRate](Frame frame) { return tracktion::TimePosition::fromSamples(frame, sampleRate); };
	for (auto* track : te::getAudioTracks(edit))
	{
		const auto clips = track->getClips();
		for (auto* clip : clips)
		{
			const auto time = clip->getPosition().time;
			const auto first = tracktion::toSamples(time.getStart(), sampleRate);
			const auto last = tracktion::toSamples(time.getEnd(), sampleRate);
			if (first >= end || (start && last <= *start))
			{
				clip->removeFromParent();
				continue;
			}
			const auto trimStart = start && first < *start;
			if (last <= end && !trimStart) continue;
			const auto stretchSpan = te::soundscaper_split_stretch::capture(*clip);
			// Range edits retain the authored fades at the surviving source frames.
			if (last > end) te::deleteRegion(*clip, {position(end), time.getEnd()});
			if (trimStart) te::deleteRegion(*clip, {time.getStart(), position(*start)});
			te::soundscaper_split_stretch::store(*clip, stretchSpan);
		}
	}
}

std::optional<Frame> writeStretchedWave(te::Engine& engine, const te::AudioFile& source,
                                       const te::AudioClipBase::ProxyRenderingInfo& rendering,
                                       const juce::File& destination, std::atomic<float>& progress,
                                       const std::atomic_bool* cancelled)
{
	const auto sourceInfo = source.getInfo();
	const auto sampleRate = rendering.outputSampleRate(sourceInfo.sampleRate);
	const auto duration = rendering.clipTime.getLength();
	if (!(duration > tracktion::TimeDuration{} && duration.inSeconds() <= te::Edit::getMaximumEditEnd().inSeconds()))
		return std::nullopt;
	auto* format = engine.getAudioFileFormatManager().getWavFormat();
	const auto layout = format->isChannelLayoutSupported(sourceInfo.channelLayout) ? sourceInfo.channelLayout
		: juce::AudioChannelSet::discreteChannels(sourceInfo.numChannels);
	te::AudioFileWriter writer(te::AudioFile(engine, destination), format,
	                          sourceInfo.numChannels, sampleRate, std::max(16, sourceInfo.bitsPerSample), sourceInfo.metadata, 0, layout);
	if (!writer.isOpen() || !rendering.render(engine, source, writer, nullptr, progress, cancelled)) return std::nullopt;
	return tracktion::toSamples(duration, sampleRate);
}

enum class ClipProxyMode { reverse, warp, stretch, effects };

bool prepareRenderProxy(te::WaveAudioClip& wave, const te::AudioFile& source, const te::AudioFile& proxy, ClipProxyMode mode,
                        std::set<juce::File>& prepared, const std::atomic_bool* cancelled)
{
	const auto file = proxy.getFile();
	if (file == juce::File{} || file == source.getFile()) return false;
	if (!prepared.insert(file).second) return true;
	auto& engine = wave.edit.engine;
	const std::unique_ptr<juce::AudioFormatReader> original(te::AudioFileUtils::createReaderFor(engine, source.getFile()));
	if (!original || original->lengthInSamples <= 0) return false;
	juce::TemporaryFile staging(file, juce::TemporaryFile::useHiddenFile);
	std::atomic<float> progress{0};
	const auto reversed = mode == ClipProxyMode::reverse;
	const auto effects = mode == ClipProxyMode::effects;
	auto expectedRate = original->sampleRate;
	auto expectedFrames = static_cast<Frame>(original->lengthInSamples);
	if (reversed)
	{
		if (!te::AudioFileUtils::reverse(engine, source.getFile(), staging.getFile(), progress, nullptr, true, cancelled)) return false;
	}
	else if (effects)
	{
		if (!wave.getClipEffects()->renderBuiltInsForExport(te::AudioFile(engine, staging.getFile()), source, cancelled)) return false;
		expectedFrames = 1;
	}
	else
	{
		const auto info = mode == ClipProxyMode::warp ? te::WarpTimeRenderJob::prepareRenderingInfo(wave, source)
			: wave.createProxyRenderingInfo();
		expectedRate = info->outputSampleRate(expectedRate);
		const auto stretchedFrames = writeStretchedWave(engine, source, *info, staging.getFile(), progress, cancelled);
		if (!stretchedFrames) return false;
		expectedFrames = *stretchedFrames;
	}
	{
		const std::unique_ptr<juce::AudioFormatReader> derived(te::AudioFileUtils::createReaderFor(engine, staging.getFile()));
		if (!derived || derived->sampleRate != expectedRate || (!effects && derived->numChannels != original->numChannels)
		    || derived->lengthInSamples < expectedFrames || (reversed && derived->lengthInSamples != expectedFrames))
			return false;
	}
	if (!staging.overwriteTargetFileWithTemporary()) return false;
	engine.getAudioFileManager().validateFile(proxy, true);
	return proxy.isValid();
}

const char* prepareRenderClips(te::Edit& edit, std::set<juce::File>& prepared, const std::atomic_bool* cancelled)
{
	for (auto* track : te::getAudioTracks(edit))
		for (auto* clip : track->getClips())
		{
			auto* wave = dynamic_cast<te::WaveAudioClip*>(clip);
			if (!wave) continue;
			// Schedule the same update as live Edit loading. The graph's fade getters
			// run the pending calculation synchronously when they read the fade lengths.
			if (wave->getAutoCrossfade()) wave->updateAutoCrossfadesAsync(false);
			const bool reversed = wave->getIsReversed();
			const bool warped = wave->getWarpTime();
			// The detached renderer runs on the message thread, so queued proxy jobs cannot finish here.
			if (wave->needsRender())
			{
				wave->updateSourceFile();
				const te::AudioFile source(edit.engine, wave->getOriginalFile());
				const auto mode = reversed ? ClipProxyMode::reverse : (warped ? ClipProxyMode::warp : ClipProxyMode::effects);
				if (!prepareRenderProxy(*wave, source, wave->getAudioFile(), mode, prepared, cancelled))
					return reversed ? "Tracktion could not render a reversed clip source"
						: (warped ? "Tracktion could not render a Warp Time source" : "Tracktion could not render the clip effects");
			}
			if (wave->canUseProxy() && wave->usesTimeStretchedProxy()
			    && !prepareRenderProxy(*wave, wave->getAudioFile(), wave->getPlaybackFile(), ClipProxyMode::stretch, prepared, cancelled))
				return "Tracktion could not render a time-stretched clip proxy";
		}
	return nullptr;
}
}

#if JUCE_WASM
void prepareHostedStretchProxies(te::Edit& edit)
{
	const auto tracks = te::getAudioTracks(edit);
	const auto needsStretchProxy = std::ranges::any_of(tracks, [](auto* track)
	{
		return std::ranges::any_of(track->getClips(), [](auto* clip)
		{
			auto* wave = dynamic_cast<te::WaveAudioClip*>(clip);
			return wave && wave->canUseProxy() && wave->usesTimeStretchedProxy();
		});
	});
	if (!needsStretchProxy) return;
	std::set<juce::File> prepared;
	if (const auto* failure = prepareRenderClips(edit, prepared, nullptr)) throw std::runtime_error(failure);
}
#endif

void registerSessionEffectPlugins(te::Engine& engine)
{
	engine.getPluginManager().createBuiltInType<OfflineEffectPlugin>();
	registerGatePlugin(engine);
}

bool hasEnabledOfflineEffect(te::Edit& edit)
{
	const auto isEnabledOfflineEffect = [](auto* plugin)
	{
		return dynamic_cast<OfflineEffectPlugin*>(plugin) && plugin->isEnabled();
	};
	// The cache includes all instantiated effects, including ones retained for Undo.
	// Only enumerate clip and track attachments when an enabled effect could be present.
	if (!std::ranges::any_of(edit.getPluginCache().getPlugins(), isEnabledOfflineEffect)) return false;
	return std::ranges::any_of(te::getAllPlugins(edit, false), isEnabledOfflineEffect);
}

void requireLiveEffectSupport(te::Edit& edit, int sampleRate, int deviceFrames)
{
	if (!hasEnabledOfflineEffect(edit)) return;
#if ! JUCE_WASM
	if (sampleRate > 0 && deviceFrames > 0)
	{
		const auto attached = te::getAllPlugins(edit, false);
		if (std::ranges::all_of(attached, [=](auto* plugin)
		{
			const auto* effect = dynamic_cast<OfflineEffectPlugin*>(plugin);
			return !effect || !effect->isEnabled() || (effect->playback && effect->playback->matches(sampleRate, deviceFrames));
		})) return;
	}
#else
	static_cast<void>(sampleRate);
	static_cast<void>(deviceFrames);
#endif
	throw std::invalid_argument("This Tracktion Edit has an effect that requires offline rendering");
}

#if ! JUCE_WASM
#include "session_playback_effects.inc"
#endif

std::uint64_t Session::insertOfflineEffect(Revision expected, TrackId id, const OfflineEffectIdentity& effect)
{
	auto& s = *state;
	s.checkRevision(expected);
	validateIdentity(effect);
	if (s.edit->getTransport().isPlaying()) throw std::invalid_argument("Stop Tracktion playback before adding an offline effect");
	auto& track = s.track(id);
	juce::ValueTree pluginState(te::IDs::PLUGIN);
	pluginState.setProperty(te::IDs::type, OfflineEffectPlugin::xmlTypeName, nullptr);
	pluginState.setProperty(formatProperty, juce::String(effect.format), nullptr);
	pluginState.setProperty(stableIdProperty, juce::String(effect.stableId), nullptr);
	pluginState.setProperty(digestProperty, juce::String(effect.sha256), nullptr);
	if (!effect.stateSha256.empty()) pluginState.setProperty(stateDigestProperty, juce::String(effect.stateSha256), nullptr);
	s.begin("Add isolated effect");
	const auto plugin = track.pluginList.insertPlugin(pluginState, -1);
	if (!plugin) throw std::invalid_argument("Tracktion could not add the effect to this track");
	s.commit();
	return plugin->itemID.getRawID();
}

std::vector<OfflineEffectSlot> Session::offlineEffects(Revision expected, TrackId id) const
{
	state->checkRevision(expected);
	std::vector<OfflineEffectSlot> result;
	for (auto* plugin : state->track(id).pluginList.getPlugins())
		if (auto* effect = dynamic_cast<OfflineEffectPlugin*>(plugin))
			result.push_back({effect->itemID.getRawID(), effect->identity()});
	return result;
}

void Session::removeOfflineEffect(Revision expected, TrackId track, std::uint64_t slot)
{
	auto& s = *state;
	s.checkRevision(expected);
	if (s.edit->getTransport().isPlaying()) throw std::invalid_argument("Stop Tracktion playback before removing an offline effect");
	for (auto* plugin : s.track(track).pluginList.getPlugins())
		if (auto* effect = dynamic_cast<OfflineEffectPlugin*>(plugin); effect && effect->itemID.getRawID() == slot)
		{
			s.begin("Remove isolated effect");
			effect->deleteFromParent();
			s.commit();
			return;
		}
	throw std::invalid_argument("The selected Tracktion effect slot is unavailable");
}

Frame Session::mixEnd() const { return state->mixEnd(); }

Frame Session::State::mixEnd() const
{
	return tracktion::toSamples(edit->getAudioClipEnd(), sampleRate);
}

void Session::render(Revision expected, const juce::File& output, Frame start, Frame end,
                     const std::atomic_bool* cancelled, OfflineEffectHost* effects, RenderFormat format,
                     std::optional<RenderClipInput> clipInput, std::optional<double> playbackRate)
{
	auto& s = *state;
	s.checkRevision(expected);
	const auto from = s.position(start);
	const auto until = s.position(end);
	if (end <= start || output.exists() || output.isSymbolicLink() || !output.hasFileExtension("wav"))
		throw std::invalid_argument("Render requires a valid range and a new WAV file");
	if (clipInput && (clipInput->end <= start || clipInput->end > end))
		throw std::invalid_argument("The Tracktion render clip range is outside the output range");
	if (playbackRate && (start != 0 || clipInput || format != RenderFormat::float32
	    || !(*playbackRate >= 0.5 && *playbackRate <= 2.0)))
		throw std::invalid_argument("The Tracktion render playback rate or range is invalid");
	const auto bitDepth = format == RenderFormat::float32 ? 32 : 16;
	const auto isCancelled = [cancelled] { return cancelled != nullptr && cancelled->load(); };
	if (isCancelled())
		throw std::runtime_error("The Tracktion render was cancelled");
	s.mediaReferences->requireAvailable("The Tracktion project media is unavailable");
	s.edit->flushState();
	std::set<juce::File> derivedSources;
	const juce::ScopeGuard cleanup{[&] {
		for (const auto& file : derivedSources) te::AudioFile(s.engine, file).deleteFile();
		if (!derivedSources.empty()) derivedSources.begin()->getParentDirectory().deleteFile();
	}};
	const auto renderEdit = s.makeEdit(s.edit->state.createCopy(), te::Edit::forRendering);
	if (!renderEdit)
		throw std::runtime_error("Cannot detach the Tracktion Edit for rendering");
	if (clipInput)
		restrictRenderClipInput(*renderEdit, s.sampleRate, clipInput->isolateStart ? std::optional<Frame>(start) : std::nullopt, clipInput->end);
	const auto* sourceFailure = prepareRenderClips(*renderEdit, derivedSources, cancelled);
	if (isCancelled())
		throw std::runtime_error("The Tracktion render was cancelled");
	if (sourceFailure)
		throw std::invalid_argument(sourceFailure);
	RenderBindings bindings;
	bindings.attach(*renderEdit, effects, s.sampleRate);

	juce::TemporaryFile staging(output);
	std::optional<juce::TemporaryFile> unstretched;
	if (playbackRate && *playbackRate != 1.0) unstretched.emplace(output);
	te::Renderer::Parameters params(*renderEdit);
	params.destFile = unstretched ? unstretched->getFile() : staging.getFile();
	params.audioFormat = s.engine.getAudioFileFormatManager().getWavFormat();
	params.time = {from, until};
	params.tracksToDo = te::toBitSet(te::getAllTracks(*renderEdit));
	params.sampleRateForAudio = s.sampleRate;
	params.blockSizeForAudio = bindings.renderBlockSize();
	params.bitDepth = bitDepth;
	params.canRenderInMono = false;
	params.checkNodesForAudio = false;
	params.useMasterPlugins = true;
	auto task = te::render_utils::createRenderTask(params, "Soundscaper render", nullptr, nullptr);
	if (!task)
		throw std::runtime_error("Tracktion could not prepare the render");
	task->setCancellationCheck([&] { return isCancelled() || bindings.failed.load(); });
	while (task->runJob() != juce::ThreadPoolJob::jobHasFinished) {}
	if (isCancelled())
		throw std::runtime_error("The Tracktion render was cancelled");
	if (bindings.failed.load())
		throw std::invalid_argument("An isolated Tracktion effect failed during rendering");
	if (task->errorMessage.isNotEmpty() || !isCompleteWav(params.destFile, s.sampleRate, end - start, bitDepth))
		throw std::invalid_argument("Tracktion could not write a complete WAV export");
	if (unstretched)
	{
		const Frame frames = std::llround(end / *playbackRate);
		const auto stretched = stretchRenderMix(s.engine, unstretched->getFile(), staging.getFile(),
		                                        s.sampleRate, frames, *playbackRate, cancelled);
		if (isCancelled()) throw std::runtime_error("The Tracktion render was cancelled");
		if (!stretched || !isCompleteWav(staging.getFile(), s.sampleRate, frames, bitDepth))
			throw std::invalid_argument("Tracktion could not write a complete pitch-preserving playback mix");
	}
	if (!staging.overwriteTargetFileWithTemporary())
		throw std::invalid_argument("Tracktion could not publish the WAV export");
}
}
