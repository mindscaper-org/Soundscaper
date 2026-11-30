// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session.h"

#include <tracktion_engine/tracktion_engine.h>

#include <array>
#include <functional>
#include <stdexcept>

#if ! JUCE_WASM
#include "session_live_input.h"
#endif

namespace soundscaper::tracktion_backend
{
namespace te = tracktion::engine;

inline constexpr auto mediaDirectory = "media";
inline constexpr juce::int64 maximumProjectEditBytes = 16 * 1024 * 1024;
inline void requireReopenableEditSize(juce::int64 size)
{
	if (size > maximumProjectEditBytes)
		throw std::invalid_argument("The Tracktion Edit exceeds the 16 MiB limit");
}
juce::File ownedMediaFile(const juce::File& directory, const juce::String& reference);
bool hasReadableWaveFrames(const juce::File&);
bool isInlineMidiClip(const te::Clip&);
void copyOwnedWave(const juce::File& source, const juce::File& destination, const char* failure);
te::AudioTrack* findActiveAudioTrack(const te::Edit&, te::EditItemID);
ClipView summarizeClip(const te::Clip&, int sampleRate);
std::optional<IndexedClip> describeClipPlacement(const te::AudioTrack&, te::Clip&, int sampleRate);

void registerSessionEffectPlugins(te::Engine&);
bool hasEnabledOfflineEffect(te::Edit&);
void requireLiveEffectSupport(te::Edit&, int sampleRate = 0, int deviceFrames = 0);
#if JUCE_WASM
void prepareHostedStretchProxies(te::Edit&);
#endif
std::array<te::AutomatableParameter*, 2> trackAutomationParameters(te::AudioTrack&);
void registerGatePlugin(te::Engine&);

class SessionBehaviour final : public te::EngineBehaviour
{
public:
	bool autoInitialiseDeviceManager() override { return false; }
	int getNumberOfCPUsToUseForAudio() override
	{
#if JUCE_WASM
		return audioCPUs.value_or(1);
#else
		return audioCPUs ? *audioCPUs : te::EngineBehaviour::getNumberOfCPUsToUseForAudio();
#endif
	}
	std::optional<int> audioCPUs;
	bool shouldLoadPlugin(te::ExternalPlugin&) override { return false; }
#if defined(SOUNDSCAPER_TRACKTION_PIPEWIRE)
	void addHostAudioIODeviceTypes(juce::OwnedArray<juce::AudioIODeviceType>&) override;
#endif
	bool isDescriptionOfWaveDevicesSupported() override { return true; }
	void describeWaveDevices(std::vector<te::WaveDeviceDescription>&, juce::AudioIODevice&, bool input) override;
	juce::File getFileForNewAudioRecording(te::Track&, const juce::String& extension) override;
	juce::File recordingFile;
};

class BrowserSavedEdit final : private juce::ValueTree::Listener
{
public:
	explicit BrowserSavedEdit(const juce::ValueTree& tree) : editState(tree) { editState.addListener(this); }
	~BrowserSavedEdit() override { editState.removeListener(this); }

	bool canReuse(te::Edit& edit, const juce::File& file)
	{
		if (changed || identifier == 0 || file.isSymbolicLink() || !file.hasWriteAccess()
		    || file.getFileIdentifier() != identifier || file.getSize() != length || file.getLastModificationTime() != modified)
			return false;
		// Tracktion can flush plugin and track state outside the editor revision.
		edit.flushState();
		return !changed;
	}

	void published(const juce::File& file)
	{
		identifier = file.getFileIdentifier();
		length = file.getSize();
		modified = file.getLastModificationTime();
		changed = false;
	}

private:
	void valueTreePropertyChanged(juce::ValueTree&, const juce::Identifier&) override { changed = true; }
	void valueTreeChildAdded(juce::ValueTree&, juce::ValueTree&) override { changed = true; }
	void valueTreeChildRemoved(juce::ValueTree&, juce::ValueTree&, int) override { changed = true; }
	void valueTreeChildOrderChanged(juce::ValueTree&, int, int) override { changed = true; }

	juce::ValueTree editState;
	juce::uint64 identifier = 0;
	juce::int64 length = 0;
	juce::Time modified;
	std::atomic_bool changed {true};
};

class EditMediaReferences final : private juce::ValueTree::Listener
{
public:
	explicit EditMediaReferences(te::Edit& edit) : edit(edit) { edit.state.addListener(this); }
	~EditMediaReferences() override { edit.state.removeListener(this); }

	void requireAvailable(const char* failure, std::vector<std::string>* referencedMedia = nullptr);

private:
	void valueTreePropertyChanged(juce::ValueTree&, const juce::Identifier& property) override
	{
		if (property == te::IDs::source) changed = true;
	}
	void valueTreeChildAdded(juce::ValueTree&, juce::ValueTree& child) override { markAttachmentChange(child); }
	void valueTreeChildRemoved(juce::ValueTree&, juce::ValueTree& child, int) override { markAttachmentChange(child); }
	void markAttachmentChange(const juce::ValueTree& child)
	{
		if (te::Clip::isClipState(child) || te::TrackList::isTrack(child)) changed = true;
	}

	te::Edit& edit;
	std::atomic_bool changed {true};
	std::optional<std::vector<juce::String>> references;
};

struct Session::State
{
	State(const juce::File& directory, const juce::File& stateDirectory, OpenMode, int sampleRate);
	std::unique_ptr<te::Edit> makeEdit(juce::ValueTree, te::Edit::EditRole);
	juce::ValueTree newProject(int rate);
	juce::ValueTree openProject() const;
	juce::File requireMediaDirectory() const;
	tracktion::TimePosition position(Frame) const;
	te::ClipPosition clipPlacement(const te::Clip&, Frame start) const;
	void checkRevision(Revision, bool finishingRecording = false) const;
	void requireNoRecording() const;
	te::AudioTrack& track(TrackId) const;
	std::pair<te::AudioTrack&, te::Clip&> clip(ClipId) const;
	void begin(const char* name);
	void commit(bool keepsPlaybackMedia = false);
	void rollback();
	Frame mixEnd() const;
	Frame playbackMixEnd() const;
	void refreshPlaybackEnd();
	std::vector<ClipId> deleteRange(RangeDeleteMode, std::optional<TrackId>, Frame start, Frame end, const std::function<void()>& publish = {});

	void releaseRecordingInput();

	struct Recording
	{
		TrackId track;
		juce::File file;
		bool native;
		std::optional<juce::AudioDeviceManager::AudioDeviceSetup> outputSetup;
		juce::String inputId;
		bool restoreLoop;
		bool restorePunch;
	};

	struct PlaybackSource
	{
		te::AudioFile ownedFile;
		bool needsDirectReader;
	};

	juce::File directory;
	juce::File editFile;
	te::Engine engine;
	std::unique_ptr<te::Edit> edit;
	std::optional<EditMediaReferences> mediaReferences;
	Revision revision = 0;
	std::optional<Revision> playbackMediaRevision;
	std::vector<PlaybackSource> playbackMedia;
	juce::ReferenceCountedArray<te::WaveAudioClip> playbackDerivedClips;
	bool playbackDerivedGraphPending = false;
	int sampleRate = 0;
	te::HostedAudioDeviceInterface* playback = nullptr;
	int playbackBlockFrames = 0;
	int hostedSampleRate = 0;
	bool hostedMonoInput = false;
	bool systemOutput = false;
	bool outputWasInterrupted = false;
	bool systemDeviceManagerInitialised = false;
	std::optional<AudioSetup> preferredAudioSetup;
	std::optional<AppliedAudioSetup> systemAudioSetup;
	juce::String systemOutputName, systemHostName;
	void initialiseSystemDevices();
	void openInputOnly(int channelCount = 1, bool liveInput = false);
	juce::String recordingInputName() const;
	bool hasSystemOutput() const;
	void setPlaybackBand(std::optional<PlaybackBand>);
	bool hasPlaybackBand = false;
	std::optional<Recording> recording;
#if ! JUCE_WASM
	std::unique_ptr<LiveInput> liveInput;
	std::vector<te::Plugin::Ptr> playbackEffects;
	std::pair<int, int> playbackEffectFormat() const;
	void clearPlaybackEffects();
	void resetPlaybackEffectClock() noexcept;
#endif
	std::optional<InterruptedTake> recoveredRecording;
	std::unique_ptr<juce::Timer> deviceLossMonitor;
	std::atomic<Frame> playbackEnd {-1};
	std::optional<Frame> playbackSelectionEnd;
	std::atomic<Frame> hostedCompletedFrame {-1};
	std::optional<BrowserSavedEdit> savedBrowserEdit;
};
}
