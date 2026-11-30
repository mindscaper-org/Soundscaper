// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "tracktion-transport-loop.inc"

#include <algorithm>
#include <cmath>
#include <functional>
#include <iostream>
#include <map>
#include <stdexcept>

#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
#include "pipewire_device.h"
#endif

namespace soundscaper::tracktion_backend
{
namespace
{
class DeviceLossMonitor final : public juce::Timer
{
public:
	explicit DeviceLossMonitor(std::function<void()> poll) : inspect(std::move(poll)) {}

private:
	void timerCallback() override { inspect(); }
	std::function<void()> inspect;
};
}

Session::~Session()
{
	if (state->deviceLossMonitor) state->deviceLossMonitor->stopTimer();
#if ! JUCE_WASM
	if (state->liveInput)
		for (auto* input : state->edit->getAllInputDevices())
			input->removeConsumer(state->liveInput.get());
#endif
	if (state->recording)
	{
		state->edit->getTransport().stop(true, true, false);
		state->recording->file.deleteFile();
	}
	if (state->systemDeviceManagerInitialised)
		state->engine.getDeviceManager().deviceManager.closeAudioDevice();
#if ! JUCE_WASM
	if (!state->playbackEffects.empty())
	{
		state->edit->getTransport().freePlaybackContext();
		state->clearPlaybackEffects();
	}
#endif
}

int Session::setPlaybackWorkers(int workers)
{
	if (workers < 0 || workers > 8 || isPlaying() || isRecording())
		throw std::invalid_argument("Stop Tracktion playback and recording before setting its audio worker limit");
	auto& engine = state->engine;
	auto& behaviour = static_cast<SessionBehaviour&>(engine.getEngineBehaviour());
	const auto cpus = std::clamp(workers + 1, 1, std::max(1, juce::SystemStats::getNumCpus()));
	if (behaviour.audioCPUs != cpus)
	{
		behaviour.audioCPUs = cpus;
		engine.getDeviceManager().updateNumCPUs();
	}
	return cpus - 1; // Tracktion also runs graph tasks on the audio callback thread.
}

void Session::preparePlayback(int blockFrames, bool monoInput, int deviceSampleRate)
{
	auto& s = *state;
	const auto rate = deviceSampleRate == 0 ? s.sampleRate : deviceSampleRate;
	if (s.playback && s.playbackBlockFrames == blockFrames && s.hostedMonoInput == monoInput && s.hostedSampleRate == rate) return;
	if (s.systemOutput || s.playback != nullptr || blockFrames < 32 || blockFrames > 4096 || rate < 8000 || rate > 192000)
		throw std::invalid_argument("Tracktion hosted playback requires a fixed device format");
#if JUCE_WASM
	// The hosted graph can open its WAV readers as soon as it is allocated.
	// Finish stretch proxies using the renderer's Tracktion preparation path first.
	prepareHostedStretchProxies(*s.edit);
#endif
	auto& devices = s.engine.getDeviceManager();
	// Hosted callbacks are paced by the output queue. JUCE reports load up to
	// 1.0, so the device CPU limiter must not insert silent timeline stalls here.
	devices.setCpuLimitBeforeMuting(1.0);
	auto& playback = devices.getHostedAudioDeviceInterface();
	te::HostedAudioDeviceInterface::Parameters format;
	format.sampleRate = rate;
	format.blockSize = blockFrames;
	format.inputChannels = monoInput ? 1 : 0;
	format.outputChannels = 2;
	playback.initialise(format);
	playback.prepareToPlay(format.sampleRate, format.blockSize);
	for (auto* input : devices.getWaveInputDevices())
		input->setMonitorMode(te::InputDevice::MonitorMode::off);
	devices.dispatchPendingUpdates();
	s.edit->dispatchPendingUpdatesSynchronously();
	s.edit->getTransport().ensureContextAllocated();
	s.playbackBlockFrames = blockFrames;
	s.hostedSampleRate = rate;
	s.hostedMonoInput = monoInput;
	s.playback = &playback;
}

void Session::primeHostedPlayback()
{
	auto& s = *state;
	auto& transport = s.edit->getTransport();
	if (!s.playback || s.recording || transport.isPlaying() || !transport.isAllowedToReallocate() || playbackReady()) return;
	// While stopped the hosted device supplies no blocks to move a long WAV's mapped reader.
	transport.freePlaybackContext();
	transport.ensureContextAllocated();
}

bool Session::State::hasSystemOutput() const
{
	auto& manager = engine.getDeviceManager().deviceManager;
	auto* device = manager.getCurrentAudioDevice();
	if (!systemOutput || device == nullptr || !device->isOpen()) return false;
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	if (pipeWireOutput(device) == PipeWireRoute::interrupted) return false;
#endif
	if (!systemAudioSetup) return true;
	const auto& applied = *systemAudioSetup;
	const auto setup = manager.getAudioDeviceSetup();
	return device->getTypeName() == systemHostName && setup.outputDeviceName == systemOutputName
		&& setup.sampleRate == applied.actualSampleRate && setup.bufferSize == applied.actualBlockSize
		&& setup.outputChannels.countNumberOfSetBits() == 2
		&& setup.outputChannels.findNextSetBit(0) == applied.setup.outputChannel
		&& setup.outputChannels[applied.setup.outputChannel + 1];
}

void Session::prepareSystemOutput()
{
	auto& s = *state;
	s.requireNoRecording();
	if (s.playback != nullptr)
		throw std::invalid_argument("The Tracktion session already has a hosted device");
	auto& devices = s.engine.getDeviceManager();
	if (s.hasSystemOutput())
		return;
	if (s.preferredAudioSetup)
	{
		setAudioSetup(*s.preferredAudioSetup, AudioSetupMode::outputOnly);
		return;
	}
	devices.initialise(0, 2);
	devices.setMidiDeviceScanIntervalSeconds(0);
	s.systemDeviceManagerInitialised = true;
	auto* output = devices.deviceManager.getCurrentAudioDevice();
	if (output == nullptr || !output->isOpen() || output->getActiveOutputChannels().countNumberOfSetBits() < 2)
	{
		devices.deviceManager.closeAudioDevice();
		throw std::invalid_argument("Tracktion could not open the default stereo output device");
	}
	s.systemOutput = true;
	s.outputWasInterrupted = false;
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	const ScopedPipeWireOutputClock outputClock(devices.deviceManager);
#endif
	devices.dispatchPendingUpdates();
	s.edit->getTransport().ensureContextAllocated();
}

bool Session::playbackReady() const
{
	auto& s = *state;
	if (s.playback == nullptr && !s.hasSystemOutput())
		return false;
	if (s.playbackMediaRevision != s.revision)
	{
		std::map<juce::File, bool> files;
		std::map<juce::String, decltype(files)::iterator> references;
		te::Clip::Array restoredSources;
		juce::ReferenceCountedArray<te::WaveAudioClip> derived;
		for (auto* track : te::getAudioTracks(*s.edit))
			for (auto* clip : track->getClips())
			{
				if (isInlineMidiClip(*clip)) continue;
				const auto& owned = clip->getSourceFileReference();
				const auto [reference, firstReference] = references.try_emplace(owned.source.get());
				if (firstReference)
				{
					auto file = owned.getFile();
					if (file == juce::File{}) return false;
					const auto [source, inserted] = files.try_emplace(std::move(file), false);
					if (inserted && ownedMediaFile(s.directory, juce::String(mediaDirectory) + "/" + source->first.getFileName()) != source->first)
						return false;
					reference->second = source;
				}
				if (auto* wave = dynamic_cast<te::WaveAudioClip*>(clip);
				    wave && (wave->needsRender() || (wave->canUseProxy() && wave->usesTimeStretchedProxy()))) derived.add(wave);
				else reference->second->second = true;
				if (clip->getCurrentSourceFile() == juce::File{}) restoredSources.add(clip);
			}
		// Undo can initialise a clip while its source is absent, leaving the playback graph silent after the file returns.
		if (!restoredSources.isEmpty())
		{
			for (auto* clip : restoredSources)
			{
				clip->sourceMediaChanged();
				if (clip->getCurrentSourceFile() == juce::File{}) return false;
			}
			s.edit->restartPlayback();
			s.edit->dispatchPendingUpdatesSynchronously();
		}
		// Start source renders and stretch proxies before waiting for the graph to open their output.
		for (auto* wave : derived)
		{
			if (wave->needsRender()) wave->updateSourceFile();
			wave->beginRenderingNewProxyIfNeeded();
		}
		s.playbackMedia.clear();
		s.playbackMedia.reserve(files.size());
		for (const auto& [file, direct] : files) s.playbackMedia.push_back({te::AudioFile(s.engine, file), direct});
		s.playbackDerivedGraphPending = !derived.isEmpty();
		s.playbackDerivedClips = std::move(derived);
		s.playbackMediaRevision = s.revision;
	}
	if (s.playbackMedia.empty()) return true;
	// Paths and hashes are fixed for this revision, but files can disappear or
	// become symlinks without an Edit. Check the common directory once per poll.
	if (s.directory.getChildFile(mediaDirectory).isSymbolicLink()) return false;
	auto& cache = s.engine.getAudioFileManager().cache;
	if (!std::ranges::all_of(s.playbackMedia, [&](const auto& source)
	{
		const auto& file = source.ownedFile.getFile();
		return !file.isSymbolicLink() && file.existsAsFile()
			&& (!source.needsDirectReader || cache.hasMappedReader(source.ownedFile, 0));
	})) return false;
	if (s.playbackDerivedGraphPending)
	{
		if (!s.edit->getTransport().isAllowedToReallocate() || !std::ranges::all_of(s.playbackDerivedClips, [](auto* clip)
		{
			const auto source = clip->getPlaybackFile();
			const auto& file = source.getFile();
			return file != clip->getOriginalFile() && file.existsAsFile() && !file.isSymbolicLink() && source.isValid();
		})) return false;
		// Rebuild if the first graph opened before the derived WAV was available.
		s.edit->restartPlayback();
		s.edit->dispatchPendingUpdatesSynchronously();
		s.playbackDerivedGraphPending = false;
	}
	// The graph reads the generated WAV while the original remains owned by the project.
	return std::ranges::all_of(s.playbackDerivedClips, [&](auto* clip)
	{
		const auto playback = clip->getPlaybackFile();
		const auto& file = playback.getFile();
		return file.existsAsFile() && !file.isSymbolicLink() && cache.hasMappedReader(playback, 0);
	});
}

bool Session::isPlaying() const { return state->edit->getTransport().isPlaying(); }

#if ! JUCE_WASM
std::vector<std::pair<juce::String, double>> Session::effectTimings() const
{
	std::vector<std::pair<juce::String, double>> timings;
	if (!isPlaying()) return timings;
	for (auto* plugin : te::getAllPlugins(*state->edit, false))
	{
		if (!plugin->isEnabled()) continue;
		auto key = plugin->state.getProperty("soundscaperCpuProfileKey").toString();
		const auto elapsed = plugin->getCpuUsage() * 100.0;
		if (key.isNotEmpty() && key.length() <= 384 && elapsed > 0.0)
			timings.emplace_back(std::move(key), elapsed);
	}
	return timings;
}
#endif

Frame Session::State::playbackMixEnd() const
{
	auto end = edit->getAudioClipEnd();
	if (static_cast<bool>(edit->state.getProperty("soundscaperClipTails", false)))
		for (auto* track : te::getAudioTracks(*edit))
			for (auto* clip : track->getClips())
				if (clip->state.hasProperty("soundscaperClipRackTail"))
					end = std::max(end, clip->getPosition().getEnd() + clip->getTail());
	return tracktion::toSamples(end, sampleRate);
}

void Session::State::refreshPlaybackEnd()
{
	if (!playbackSelectionEnd && playbackEnd.load() >= 0 && hostedCompletedFrame.load() < 0)
		playbackEnd.store(playbackMixEnd());
}

bool Session::outputInterrupted() const
{
	const auto& s = *state;
	if (s.outputWasInterrupted) return true;
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	auto& manager = s.engine.getDeviceManager().deviceManager;
	return pipeWireOutput(manager.getCurrentAudioDevice()) == PipeWireRoute::interrupted;
#else
	return false;
#endif
}

void Session::watchAudioDevice()
{
	auto& s = *state;
	if (s.playback != nullptr || (!isRecording() && !isPlaying())) return;
	if (!s.deviceLossMonitor)
		s.deviceLossMonitor = std::make_unique<DeviceLossMonitor>([this]
		{
			auto& s = *state;
			auto* device = s.engine.getDeviceManager().deviceManager.getCurrentAudioDevice();
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
			if (pipeWireOutput(device) == PipeWireRoute::interrupted)
			{
				s.outputWasInterrupted = true;
				if (!isRecording() && isPlaying())
				{
					const auto frame = std::max(Frame{}, playbackPosition());
					stop();
					s.edit->getTransport().setPosition(tracktion::TimePosition::fromSamples(frame, s.sampleRate));
				}
			}
#endif
			if (!isRecording())
			{
				const auto end = s.playbackEnd.load();
				auto& transport = s.edit->getTransport();
				auto* context = transport.getCurrentPlaybackContext();
				if (end >= 0 && device && context && isPlaying() && !context->getPendingPositionChange())
				{
					const auto rate = device->getCurrentSampleRate();
					const auto queued = rate > 0 ? tracktion::toSamples(
						tracktion::TimeDuration::fromSamples(std::max(0, device->getOutputLatencyInSamples()), rate), s.sampleRate) : Frame{};
					const auto audible = playbackPosition();
					if (audible >= end + queued && context->getPosition() >= s.position(end))
					{
						stop();
						transport.setPosition(s.position(end));
						return;
					}
				}
				if (!isPlaying())
				{
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
					setPipeWirePlaybackActive(device, false);
#endif
					s.deviceLossMonitor->stopTimer();
				}
				return;
			}
			// The engine may stop on a disk write failure while the session still owns the take.
			auto interrupted = !s.edit->getTransport().isRecording();
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
			interrupted = interrupted || pipeWireCapture(device) == PipeWireRoute::interrupted;
#endif
			if (!interrupted) return;
			const auto before = s.revision;
			try
			{
				const auto item = finishRecording(before, false);
				s.recoveredRecording = InterruptedTake{before, s.revision, item};
			}
			catch (const std::exception& error)
			{
				std::cerr << "Could not recover the interrupted Tracktion recording. " << error.what() << '\n';
			}
		});
	s.deviceLossMonitor->startTimer(40);
}

bool Session::hasShortPlaybackLoop() const
{
	return te::soundscaperHasShortPlaybackLoop(state->edit->getTransport());
}

void Session::play(Frame start, bool withoutLoop, std::optional<Frame> selectionEnd, std::optional<PlaybackBand> band)
{
	auto& s = *state;
	s.requireNoRecording();
#if ! JUCE_WASM
	const auto [rate, frames] = s.playbackEffectFormat();
	requireLiveEffectSupport(*s.edit, rate, frames);
#else
	requireLiveEffectSupport(*s.edit);
#endif
	if (s.playback == nullptr && !s.hasSystemOutput())
		throw std::invalid_argument("Prepare the Tracktion playback device before playing");
	auto& transport = s.edit->getTransport();
	const auto shortLoop = hasShortPlaybackLoop();
	if (shortLoop && !withoutLoop && !selectionEnd)
		throw std::invalid_argument("The saved loop is too short for playback. Choose Play once to hear the project without looping.");
	if (withoutLoop && !shortLoop)
		throw std::invalid_argument("Play once is available when the saved loop is too short.");
	const auto requested = s.position(start);
	if (selectionEnd && *selectionEnd <= start)
		throw std::invalid_argument("Playback selection must contain at least one frame");
	if (band && !selectionEnd) throw std::invalid_argument("Spectral playback requires a time selection");
	s.setPlaybackBand(band);
	const auto endSeconds = selectionEnd ? s.position(*selectionEnd).inSeconds() : -1.0;
	transport.soundscaperSelectionEndSeconds.store(endSeconds);
	s.playbackSelectionEnd = selectionEnd;
	const auto end = selectionEnd ? *selectionEnd
		: (te::soundscaperPlaybackLoops(transport) || s.edit->getIsPreviewEdit() ? Frame{-1} : s.playbackMixEnd());
	s.hostedCompletedFrame.store(-1);
	s.playbackEnd.store(end);
	transport.setPosition(!selectionEnd && end > 0 && start >= end ? tracktion::TimePosition{} : requested);
#if ! JUCE_WASM
	s.resetPlaybackEffectClock();
#endif
	transport.play(false);
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	setPipeWirePlaybackActive(s.engine.getDeviceManager().deviceManager.getCurrentAudioDevice(), transport.isPlaying());
#endif
	watchAudioDevice();
}

void Session::seek(Frame frame)
{
	auto& s = *state;
	s.requireNoRecording();
	auto& transport = s.edit->getTransport();
	const auto position = s.position(frame);
	const auto sameActivePosition = transport.isPlaying() && transport.getPosition() == position;
	s.hostedCompletedFrame.store(-1);
	transport.setPosition(position);
#if ! JUCE_WASM
	s.resetPlaybackEffectClock();
#endif
	// Setting the stored position to its existing value leaves the active graph's playhead unchanged.
	if (!sameActivePosition) return;
	const auto loop = transport.getLoopRange();
	const auto target = te::soundscaperPlaybackLoops(transport) ? std::clamp(position, loop.getStart(), loop.getEnd()) : position;
	transport.setPosition(target, target);
}

void Session::setLoop(bool enabled, Frame start, Frame end)
{
	auto& s = *state;
	s.requireNoRecording();
	auto& transport = s.edit->getTransport();
	if (enabled)
	{
		const auto from = s.position(start);
		const auto until = s.position(end);
		if (start >= end)
			throw std::invalid_argument("Loop must contain at least one frame");
		transport.setLoopRange({from, until});
	}
	transport.looping = enabled;
	if (s.playbackSelectionEnd) return;
	s.hostedCompletedFrame.store(-1);
	s.playbackEnd.store(te::soundscaperPlaybackLoops(transport) || !isPlaying() || s.edit->getIsPreviewEdit() ? Frame{-1} : s.playbackMixEnd());
}

void Session::setPlaybackMonitoring(bool metronome, float gain, double rate)
{
	if (!std::isfinite(gain) || gain < 0.0f || gain > 1.0f || !std::isfinite(rate) || rate < 0.01 || rate > 3.0)
		throw std::invalid_argument("The Tracktion playback monitor setting is out of range");
	auto& transport = state->edit->getTransport();
	transport.soundscaperListeningGain.store(gain, std::memory_order_relaxed);
	transport.soundscaperMetronomeEnabled.store(metronome, std::memory_order_relaxed);
	transport.soundscaperMetronomeRate.store(rate, std::memory_order_release);
}

Frame Session::playbackPosition() const
{
	const auto& transport = state->edit->getTransport();
	auto* context = transport.getCurrentPlaybackContext();
	const auto position = transport.isPlaying() && context != nullptr
		? context->getAudibleTimelineTime()
		: transport.getPosition();
	return tracktion::toSamples(position, state->sampleRate);
}

int Session::playbackLatencyFrames() const
{
	const auto* context = state->edit->getTransport().getCurrentPlaybackContext();
	return state->playback != nullptr && context != nullptr ? std::max(0, context->getLatencySamples()) : 0;
}

void Session::stop()
{
	state->requireNoRecording();
	state->playbackEnd.store(-1);
	state->hostedCompletedFrame.store(-1);
	if (state->deviceLossMonitor) state->deviceLossMonitor->stopTimer();
	state->edit->getTransport().stop(false, false, false);
	state->edit->getTransport().soundscaperSelectionEndSeconds.store(-1.0);
	state->playbackSelectionEnd.reset();
	state->setPlaybackBand(std::nullopt);
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	setPipeWirePlaybackActive(state->engine.getDeviceManager().deviceManager.getCurrentAudioDevice(), false);
#endif
}

void Session::completeHostedPlayback()
{
	auto& s = *state;
	const auto end = s.hostedCompletedFrame.load();
	if (end < 0 || !s.playback || !isPlaying() || isRecording()) return;
	stop();
	s.edit->getTransport().setPosition(s.position(end));
}

bool Session::processPlaybackBlock(juce::AudioBuffer<float>& audio, juce::MidiBuffer& midi, const float* monoInput,
                                   HostedPlaybackBlock* result) noexcept
{
	auto& s = *state;
	audio.clear();
	const auto frames = audio.getNumSamples();
	if (s.playback == nullptr || audio.getNumChannels() != 2 || frames <= 0 || frames > s.playbackBlockFrames
	    || (monoInput ? !s.hostedMonoInput : frames != s.playbackBlockFrames))
		return false;
	if (!monoInput && s.hostedCompletedFrame.load() >= 0)
	{
		if (result) *result = {0, true};
		return true;
	}
	if (monoInput) audio.copyFrom(0, 0, monoInput, frames);
	s.playback->processBlock(audio, midi);
	if (result) *result = {frames, false};
	const auto end = s.playbackEnd.load();
	if (!monoInput && end >= 0)
		if (auto* context = s.edit->getTransport().getCurrentPlaybackContext())
		{
			// The Edit's endpoint is a project frame. The samples moving through
			// the graph, including its latency, use the hosted device clock.
			const auto first = tracktion::toSamples(context->getPosition(), s.hostedSampleRate) - context->getLatencySamples();
			const auto last = tracktion::toSamples(tracktion::TimePosition::fromSamples(end, s.sampleRate), s.hostedSampleRate);
			const auto remaining = last - first;
			if (remaining <= frames)
			{
				const auto valid = static_cast<int>(std::max(Frame{}, remaining));
				audio.clear(valid, frames - valid);
				s.hostedCompletedFrame.store(end);
				if (result) *result = {valid, true};
			}
		}
	return true;
}

}
