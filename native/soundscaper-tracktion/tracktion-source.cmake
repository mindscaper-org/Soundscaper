# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_read_tracktion_source source relative expected output)
	set(input "${source}/${relative}")
	file(SHA256 "${input}" digest)
	if(NOT digest STREQUAL expected)
		message(FATAL_ERROR "Requalify the Tracktion source patch for ${relative}")
	endif()
	set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${input}")
	file(READ "${input}" code)
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_source source destination relative expected before after)
	soundscaper_read_tracktion_source("${source}" "${relative}" "${expected}" original)
	string(REPLACE "${before}" "${after}" code "${original}")
	if(code STREQUAL original)
		message(FATAL_ERROR "The Tracktion source patch no longer matches ${relative}")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)
endfunction()

include("${CMAKE_CURRENT_LIST_DIR}/tracktion-warp-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-clip-rack-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-midi-clip-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-wave-rate-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-automation-splice.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-split-fade-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-shaped-fade-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-split-stretch-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-working-clock-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-transport-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-edit-file-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-audio-end-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-render-routing-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-routing-gain-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-delay-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-filter-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-soundscaper-pan-source.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/tracktion-metronome-source.cmake")

function(soundscaper_prepare_tracktion_source source destination)
	file(COPY "${source}/" DESTINATION "${destination}"
		PATTERN "tracktion_AudioClipBase.cpp" EXCLUDE
		PATTERN "tracktion_AudioClipBase.h" EXCLUDE
		PATTERN "tracktion_AudioFileUtils.cpp" EXCLUDE
		PATTERN "tracktion_AudioFileUtils.h" EXCLUDE
		PATTERN "tracktion_AutomatableEditItem.cpp" EXCLUDE
		PATTERN "tracktion_Clip.cpp" EXCLUDE
		PATTERN "tracktion_Clip.h" EXCLUDE
		PATTERN "tracktion_ClipEffects.cpp" EXCLUDE
		PATTERN "tracktion_ClipEffects.h" EXCLUDE
		PATTERN "tracktion_ClipOwner.h" EXCLUDE
		PATTERN "tracktion_ClipTrack.cpp" EXCLUDE
		PATTERN "tracktion_PluginNode.cpp" EXCLUDE
		REGEX "tracktion_MidiClip[.](cpp|h)$" EXCLUDE
		PATTERN "tracktion_MidiList.cpp" EXCLUDE
		REGEX "tracktion_CombiningNode[.](cpp|h)$" EXCLUDE
		REGEX "tracktion_ClickNode[.](cpp|h)$" EXCLUDE
		PATTERN "tracktion_TrackUtils.h" EXCLUDE
		PATTERN "tracktion_PlayHeadPositionNode.h" EXCLUDE
		REGEX "tracktion_TransportControl[.](cpp|h)$" EXCLUDE
		PATTERN "tracktion_Delay.cpp" EXCLUDE
		PATTERN "tracktion_Delay.h" EXCLUDE
		REGEX "tracktion_FourOscPlugin[.](cpp|h)$" EXCLUDE
		REGEX "tracktion_Oscillators[.](cpp|h)$" EXCLUDE
		REGEX "tracktion_LowPass[.](cpp|h)$" EXCLUDE
		REGEX "tracktion_VolumeAndPan[.](cpp|h)$" EXCLUDE
		PATTERN "tracktion_NodeRenderContext.cpp" EXCLUDE
		PATTERN "tracktion_NodeRenderContext.h" EXCLUDE
		PATTERN "tracktion_SourceFileReference.cpp" EXCLUDE
		REGEX "tracktion_Edit[.](cpp|h)$" EXCLUDE
		PATTERN "tracktion_EditFileOperations.cpp" EXCLUDE
		PATTERN "tracktion_EditFileOperations.h" EXCLUDE
		PATTERN "tracktion_InputDevice.h" EXCLUDE
		PATTERN "tracktion_EngineBehaviour.h" EXCLUDE
		PATTERN "tracktion_DeviceManager.cpp" EXCLUDE
		PATTERN "tracktion_TestNodes.h" EXCLUDE
		PATTERN "tracktion_TimeStretch.cpp" EXCLUDE
		PATTERN "tracktion_TimeStretch.h" EXCLUDE
		PATTERN "tracktion_WarpTimeRenderJob.h" EXCLUDE
		PATTERN "tracktion_AudioSegmentList.cpp" EXCLUDE
		PATTERN "tracktion_WaveAudioClip.cpp" EXCLUDE
		REGEX "tracktion_WaveNode[.](cpp|h)$" EXCLUDE
		PATTERN "tracktion_WaveDeviceDescription.cpp" EXCLUDE
		PATTERN "tracktion_Tempo.h" EXCLUDE
		REGEX "tracktion_FadeInOutNode[.](cpp|h)$" EXCLUDE
		REGEX "tracktion_(AutomationCurve|AutomatableParameter)[.](cpp|h)$" EXCLUDE
		REGEX "tracktion_(ClipOwner|EditNodeBuilder)[.]cpp$" EXCLUDE)
	soundscaper_patch_tracktion_wave_rate("${source}" "${destination}")
	soundscaper_prepare_tracktion_shaped_fades("${source}" "${destination}")
	soundscaper_prepare_tracktion_clip_combiner("${source}" "${destination}")
	soundscaper_prepare_tracktion_plugin_reset("${source}" "${destination}")
	soundscaper_prepare_tracktion_midi_clip("${source}" "${destination}")
	soundscaper_patch_tracktion_automation_splice("${source}" "${destination}")
	soundscaper_prepare_tracktion_stretch_segments("${source}" "${destination}")

	# An ordinary wave already plays from its source. Reserve the proxy timer
	# for derived audio, unresolved media and retiring a previous proxy.
	set(audio_clip "modules/tracktion_engine/model/clips/tracktion_AudioClipBase.cpp")
	soundscaper_read_tracktion_source("${source}" "${audio_clip}"
		"f69e557d299545f93428e7259d1965b742cebf3277b516b295d1655cfb2d3fe0" code)
	string(REPLACE [=[
void AudioClipBase::createNewProxyAsync()
{
    if (canUseProxy() || requiresRenderingSource())
        startTimer (600);
}
]=] [=[
void AudioClipBase::createNewProxyAsync()
{
    const bool renderSource = requiresRenderingSource();
    if (! renderSource && ! canUseProxy())
        return;

    if (! renderSource && state.hasType (IDs::AUDIOCLIP) && ! needsRender() && ! usesTimeStretchedProxy())
    {
        const auto original = getAudioFile();
        if (lastProxy.isNull() || lastProxy == original)
        {
            const auto info = original.getInfo();
            if (info.wasParsedOk && ! info.needsCachedProxy)
                return;
        }
    }

    startTimer (600);
}
]=] code "${code}")
	# A clip with auto crossfade disabled only needs the overlap scan to update
	# a neighbour. Skip that work when the owner has no auto crossfade clips.
	string(REPLACE
		"void AudioClipBase::updateAutoCrossfades (bool updateOverlapped)\n{\n    CRASH_TRACER"
		[=[void AudioClipBase::updateAutoCrossfades (bool updateOverlapped)
{
    CRASH_TRACER

    if (! autoCrossfade)
    {
        auto* owner = getParent();
        if (! updateOverlapped || owner == nullptr || ! owner->hasAutoCrossfadeClips())
            return;
    }]=] code "${code}")
	soundscaper_patch_tracktion_warp_segments("${code}" code)
	soundscaper_patch_tracktion_split_stretch_proxy("${code}" code)
	soundscaper_patch_tracktion_working_clock("${code}" code)
	soundscaper_patch_tracktion_clip_rack_tail("${code}" code)
	file(CONFIGURE OUTPUT "${destination}/${audio_clip}" CONTENT "${code}" @ONLY)
	set(audio_clip_header "modules/tracktion_engine/model/clips/tracktion_AudioClipBase.h")
	soundscaper_read_tracktion_source("${source}" "${audio_clip_header}"
		"b2b9162b74dd83c2816cbae8fd567db17555d92afa0a93d8b25d474c02f1c9ce" code)
	string(REPLACE "juce::ThreadPoolJob* const&, std::atomic<float>& progress) const;"
		"juce::ThreadPoolJob* const&, std::atomic<float>& progress, const std::atomic_bool* cancelled = nullptr) const;" code "${code}")
	string(REPLACE "        TimeStretcher::ElastiqueProOptions options;"
		[=[        TimeStretcher::ElastiqueProOptions options;
        double workingSampleRate = 0.0;
        double outputSampleRate (double sourceRate) const { return std::max (sourceRate, workingSampleRate); }]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${audio_clip_header}" CONTENT "${code}" @ONLY)

	# The device-less render Edit prepares derived WAV sources synchronously because
	# queued jobs need the message thread.
	set(wave_clip "modules/tracktion_engine/model/clips/tracktion_WaveAudioClip.cpp")
	soundscaper_read_tracktion_source("${source}" "${wave_clip}"
		"986e047c6dd091186c118bfe3970e26e9f8c10f38324976963dbcfe4275b66ad" code)
	string(REPLACE "    if (! edit.shouldPlay())\n        return false;"
		"    if (! edit.shouldPlay() && (edit.getEditRole() != Edit::forRendering\n        || (! getIsReversed() && ! getWarpTime() && (clipEffects == nullptr || clipEffects->size() == 0))))\n        return false;"
		code "${code}")
	string(REPLACE "    // do this here so we don't end up creating a multiple copies of a File"
		"    if (edit.getEditRole() == Edit::forRendering)\n        return {};\n\n    // do this here so we don't end up creating a multiple copies of a File"
		code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${wave_clip}" CONTENT "${code}" @ONLY)
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/clips/tracktion_ClipEffects.h"
		"8050602a7297076ebb890a85e4ca7a78776036d8081b32e2c5f2627df0f375c6"
		"    RenderManager::Job::Ptr createRenderJob (const AudioFile& destFile, const AudioFile& sourceFile) const;"
		"    RenderManager::Job::Ptr createRenderJob (const AudioFile& destFile, const AudioFile& sourceFile) const;\n    bool renderBuiltInsForExport (const AudioFile&, const AudioFile&, const std::atomic_bool* cancelled) const;")
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/clips/tracktion_ClipEffects.cpp"
		"454b2fef7bb8903a6e8eb12bbec1b095d36161a1d8cffc9e05f779ab3d30ba16"
		"RenderManager::Job::Ptr ClipEffects::createRenderJob (const AudioFile& destFile, const AudioFile& sourceFile) const"
		[=[bool ClipEffects::renderBuiltInsForExport (const AudioFile& dest, const AudioFile& source, const std::atomic_bool* cancelled) const
{
    auto& files = clip.edit.engine.getAudioFileManager();
    auto input = source;
    const auto length = TimeDuration::fromSeconds (source.getLength());
    const auto shouldCancel = [&] { return cancelled != nullptr && cancelled->load(); };
    std::vector<AudioFile> intermediate;
    const juce::ScopeGuard cleanup { [&] { for (const auto& file : intermediate) file.deleteFile(); } };

    for (auto* effect : objects)
    {
        if (shouldCancel())
            return false;
        if (effect->getType() == ClipEffect::EffectType::filter)
        {
            const auto* filter = dynamic_cast<const PluginEffect*> (effect);
            if (filter == nullptr || dynamic_cast<const VolumeAndPanPlugin*> (filter->plugin.get()) == nullptr)
                return false;
        }
        auto job = effect->createRenderJob (input, length);
        if (job == nullptr || job->destination.isNull() || job->destination == input
            || job->destination == source || job->destination == dest)
            return false;
        intermediate.push_back (job->destination);
        if (! job->setUpRender())
            return false;
        while (! shouldCancel() && ! job->renderNextBlock()) {}
        if (shouldCancel() || ! job->completeRender())
            return false;
        files.validateFile (job->destination, true);
        const auto result = job->destination.getInfo();
        const auto minimumFrames = std::min (source.getLengthInSamples(), input.getLengthInSamples()) - 1;
        if (! result.wasParsedOk || result.sampleRate != source.getSampleRate() || result.lengthInSamples <= 0
            || (effect->getType() != ClipEffect::EffectType::warpTime && result.lengthInSamples < minimumFrames))
            return false;
        input = job->destination;
    }

    return ! shouldCancel() && input.getFile().copyFileTo (dest.getFile())
        && input.getFile().getSize() == dest.getFile().getSize();
}

RenderManager::Job::Ptr ClipEffects::createRenderJob (const AudioFile& destFile, const AudioFile& sourceFile) const]=])

	soundscaper_prepare_tracktion_warp_source("${source}" "${destination}")

	# Let the same engine routine that drives live reverse jobs also honor
	# cancellation while it prepares a source on the offline message thread.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/audio_files/tracktion_AudioFileUtils.h"
		"83a01152e0888fc3dd23634ecec5e4edb1b8e453bf5ee296fa16beaaaf1462cd"
		"                         bool canCreateWavIntermediate = true);"
		"                         bool canCreateWavIntermediate = true, const std::atomic_bool* cancelled = nullptr);")
	set(audio_file_utils "modules/tracktion_engine/audio_files/tracktion_AudioFileUtils.cpp")
	soundscaper_read_tracktion_source("${source}" "${audio_file_utils}"
		"b51b2e5c3443b89e9e2782644d48cb3ba7d3e4612505e9acb13abf6fa0de60b2" code)
	string(REPLACE "std::atomic<float>& progress, juce::ThreadPoolJob* job, bool canCreateWavIntermediate)"
		"std::atomic<float>& progress, juce::ThreadPoolJob* job, bool canCreateWavIntermediate,\n                              const std::atomic_bool* cancelled)" code "${code}")
	string(REPLACE "return reverse (engine, tempFile.getFile(), destination, progress, job, false);"
		"return reverse (engine, tempFile.getFile(), destination, progress, job, false, cancelled);" code "${code}")
	string(REPLACE "    bool shouldExit = false;\n\n    while (! shouldExit)"
		"    bool shouldExit = false;\n\n    while (! shouldExit && ! (cancelled != nullptr && cancelled->load()))" code "${code}")
	string(REPLACE "        sampleNum -= numThisTime;\n        reader->read (buffers, numChans, sampleNum, numThisTime, true);"
		"        sampleNum -= numThisTime;\n        if (! reader->read (buffers, numChans, sampleNum, numThisTime, true))\n            return false;"
		code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${audio_file_utils}" CONTENT "${code}" @ONLY)

	# Serializing explicit parameter values must preserve undo and redo history.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/automation/tracktion_AutomatableEditItem.cpp"
		"3f39f3ac76fe9b43eb65d608035c589a6347d5bea540ee6fcbd2e1899913b161"
		[=[
    auto um = &edit.getUndoManager();

    if (stream.getDataSize() > 0)
        elementState.setProperty (IDs::parameters, stream.getMemoryBlock(), um);
    else
        elementState.removeProperty (IDs::parameters, um);
]=] [=[

    if (stream.getDataSize() > 0)
        elementState.setProperty (IDs::parameters, stream.getMemoryBlock(), nullptr);
    else
        elementState.removeProperty (IDs::parameters, nullptr);
]=])

	soundscaper_prepare_tracktion_clip_model("${source}" "${destination}")

	# Keep the original split margin for other clip types. Audio clips can
	# split at any valid project sample.
	set(clip_owner "modules/tracktion_engine/model/clips/tracktion_ClipOwner.cpp")
	soundscaper_read_tracktion_source("${source}" "${clip_owner}"
		"3f93361a6f6dec903aae05fa2e37c9a58e1cf38aa24c20dedda00428f25275ee" code)
	string(REPLACE "if (clip.getPosition().time.reduced (0.001s).contains (time)"
		"const auto margin = dynamic_cast<WaveAudioClip*> (&clip) != nullptr ? Clip::minimumLength : 0.001s;\n    if (clip.getPosition().time.reduced (margin).contains (time)"
		code "${code}")

	# Clip order is part of the same transaction as clip insertion. JUCE's
	# undo uses child indexes, so the sort must remain undoable.
	# Empty notifications queued by the sort must also finish before undo.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/clips/tracktion_ClipOwner.h"
		"cc332f9847996d75c8af0f20c04557692a22bd1c341afb94ac5aacabaed549db"
		"    const juce::Array<Clip*>& getClips() const;"
		"    const juce::Array<Clip*>& getClips() const;\n    bool hasAutoCrossfadeClips() const;\n    void dispatchPendingClipOrdering();")
	string(REPLACE
		"    void objectAddedOrRemoved (Clip* c)\n    {"
		[=[    void objectAddedOrRemoved (Clip* c)
    {
        if (c != nullptr)
            cachedAutoCrossfade.reset();]=] code "${code}")
	string(REPLACE
		"    void valueTreePropertyChanged (juce::ValueTree& v, const juce::Identifier& id) override\n    {\n        if (Clip::isClipState (v))"
		[=[    void valueTreePropertyChanged (juce::ValueTree& v, const juce::Identifier& id) override
    {
        if (id == IDs::autoCrossfade)
            cachedAutoCrossfade.reset();

        if (Clip::isClipState (v))]=] code "${code}")
	string(REPLACE
		"    void handleAsyncUpdate() override"
		[=[    bool hasAutoCrossfadeClips() const
    {
        if (! cachedAutoCrossfade.has_value())
            cachedAutoCrossfade = std::any_of (objects.begin(), objects.end(), [] (const Clip* clip)
            {
                return static_cast<bool> (clip->state[IDs::autoCrossfade]);
            });

        return *cachedAutoCrossfade;
    }

    mutable std::optional<bool> cachedAutoCrossfade;

    void handleAsyncUpdate() override]=] code "${code}")
	string(REPLACE "    void handleAsyncUpdate() override"
		"    void dispatchPendingOrdering() { while (isUpdatePending()) handleUpdateNowIfNeeded(); }\n\n    void handleAsyncUpdate() override"
		code "${code}")
	# JUCE notifies each individual child move. The clip projection can follow
	# that move without sorting every clip after every notification.
	string(REPLACE
		[=[    void objectOrderChanged() override          { objectAddedOrRemoved (nullptr); }]=]
		[=[    void objectOrderChanged() override          { objectAddedOrRemoved (nullptr); }

    void valueTreeChildOrderChanged (juce::ValueTree& tree, int oldIndex, int newIndex) override
    {
        if (tree != parent)
            return;

        if (! juce::isPositiveAndBelow (newIndex, tree.getNumChildren()))
        {
            ValueTreeObjectList<Clip>::valueTreeChildOrderChanged (tree, oldIndex, newIndex);
            return;
        }

        {
            const ScopedLockType sl (arrayLock);
            const auto from = indexOf (tree.getChild (newIndex));
            if (from >= 0)
            {
                auto to = from;
                const auto direction = oldIndex < newIndex ? 1 : -1;
                // The crossed siblings keep their relative order in both lists.
                for (auto index = oldIndex; index != newIndex; index += direction)
                {
                    const auto next = to + direction;
                    if (! juce::isPositiveAndBelow (next, objects.size()))
                        break;
                    if (objects.getUnchecked (next)->state == tree.getChild (index))
                        to = next;
                }
                if (from != to)
                    objects.move (from, to);
            }
        }

        objectOrderChanged();
    }]=]
		code "${code}")
	string(REPLACE "const juce::Array<Clip*>& ClipOwner::getClips() const"
		[=[void ClipOwner::dispatchPendingClipOrdering()
{
    if (clipList)
        clipList->dispatchPendingOrdering();
}

bool ClipOwner::hasAutoCrossfadeClips() const
{
    return clipList && clipList->hasAutoCrossfadeClips();
}

const juce::Array<Clip*>& ClipOwner::getClips() const]=]
		code "${code}")
	soundscaper_prepare_tracktion_split_fades("${source}" "${destination}" "${clip_owner}" "${code}")

	# The collection listener only updates grouped clips. Skip lookups when a
	# position change has no collection to update or an added clip has no group.
	set(clip_track "modules/tracktion_engine/model/tracks/tracktion_ClipTrack.cpp")
	soundscaper_read_tracktion_source("${source}" "${clip_track}"
		"874eaf51596858248829319955581c096e011cea29894e84e0ddf743557017c2" code)
	string(REPLACE "        else if (id == IDs::start || id == IDs::length)"
		"        else if ((id == IDs::start || id == IDs::length) && ! collectionClips.isEmpty())" code "${code}")
	string(REPLACE
		"    void valueTreeChildAdded (juce::ValueTree&, juce::ValueTree& child) override\n    {\n        if (Clip::isClipState (child))"
		"    void valueTreeChildAdded (juce::ValueTree&, juce::ValueTree& child) override\n    {\n        if (Clip::isClipState (child) && child.hasProperty (IDs::groupID))"
		code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${clip_track}" CONTENT "${code}" @ONLY)

	# An asynchronous track sort uses the Edit's UndoManager. Expose the
	# pending update so the host can finish it in the track edit transaction.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/tracks/tracktion_TrackUtils.h"
		"fcad3688f77edb794f819be0e8a070d249a1396bc32278b979a4095a68a541e3"
		"    static void sortTracksByType (juce::ValueTree& editState, juce::UndoManager*);"
		"    static void sortTracksByType (juce::ValueTree& editState, juce::UndoManager*);\n    void dispatchPendingOrdering() { handleUpdateNowIfNeeded(); }")

	# Use the Edit's directory even before the first save. JUCE would treat the
	# nonexistent Edit file as a directory, putting the wrong path in clip undo.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/edit/tracktion_SourceFileReference.cpp"
		"9d13160775f14680a86b9925f9208c2b286b6a25abc655a7c976e34645b64ad3"
		"return newFile.getRelativePathFrom (editFile);"
		"return newFile.getRelativePathFrom (editFile.getParentDirectory()).replaceCharacter (juce::File::getSeparatorChar(), '/');")

	soundscaper_prepare_tracktion_edit_files("${source}" "${destination}")
	soundscaper_prepare_tracktion_audio_end("${source}" "${destination}")

	# Completing the render loop after a failed audio write must report failure.
	set(render_context "modules/tracktion_engine/playback/graph/tracktion_NodeRenderContext.cpp")
	soundscaper_read_tracktion_source("${source}" "${render_context}"
		"40f8e18c146c05e93dc40a54602a6af674ca81a6253120e4782e9a59ae5af6a2" code)
	string(REPLACE [=[
         && ! writer->appendBuffer (buffer, blockSizeSamples))
        return WriteResult::failed;
]=] [=[
         && ! writer->appendBuffer (buffer, blockSizeSamples))
    {
        owner.errorMessage = TRANS("Couldn't write to target file");
        return WriteResult::failed;
    }
]=] code "${code}")
	# A latency-compensated slice may begin within a block. Preserve the
	# slice offset when wrapping it for WAV delivery, also on a short range.
	set(beforeLatencySlice "${code}")
	string(REPLACE "blockOffset = destView.getNumFrames() - blockSize;"
		"blockOffset = numToDrop;" code "${code}")
	string(REPLACE "juce::AudioBuffer<float> buffer (block.data.channels, numOutputChans, blockSizeSamples);"
		"auto buffer = tracktion::graph::toAudioBuffer (block);" code "${code}")
	if(code STREQUAL beforeLatencySlice)
		message(FATAL_ERROR "The Tracktion render latency slice patch no longer matches")
	endif()
	# Process the same pre-roll blocks without wall-clock delays for the
	# synchronous rack processors. Asynchronous plugins still get warm-up time.
	string(REPLACE "    plugins = findAllPlugins (*nodePlayer->getNode());"
		[=[    plugins = findAllPlugins (*nodePlayer->getNode());
    waitDuringPreroll = r.realTimeRender || std::any_of (plugins.begin(), plugins.end(), [] (const Plugin* plugin)
    {
        const auto type = plugin->state.getProperty (IDs::type).toString();
        return dynamic_cast<const VolumeAndPanPlugin*> (plugin) == nullptr
            && type != "soundscaperGate" && type != "soundscaperBassTreble"
            && type != "soundscaperClassicFilter" && type != "soundscaperAudacityPhaser" && type != "soundscaperWahwah"
            && type != "soundscaperDistortion" && type != "soundscaperDeesser" && type != "soundscaperMultibandCompressor"
            && type != "soundscaperAudacityCompressor" && type != "soundscaperAudacityLimiter" && type != "soundscaperAudacityReverb"
            && type != "soundscaperSavedCompressor" && type != "soundscaperSavedLimiter" && type != "soundscaperRoomReverb"
            && type != "soundscaperHumRemoval" && type != "soundscaperClickRemoval";
    });]=] code "${code}")
	string(REPLACE
		[=[    else
    {
        // for the pre-count blocks, sleep to give things a chance to get going
        juce::Thread::sleep ((int) (blockLength.inSeconds() * 1000));
    }]=]
		[=[    else if (waitDuringPreroll)
    {
        // Plugins that may initialise asynchronously still receive wall-clock warm-up time.
        juce::Thread::sleep ((int) (blockLength.inSeconds() * 1000));
    }]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${render_context}" CONTENT "${code}" @ONLY)
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/playback/graph/tracktion_NodeRenderContext.h"
		"265b6bee4a3fe7d043f7c591e056bed95b1d3f10d3a91356a70ba3c3713b294b"
		"    int numPreRenderBlocks = 0;"
		"    int numPreRenderBlocks = 0;\n    bool waitDuringPreroll = true;")

	soundscaper_prepare_tracktion_transport("${source}" "${destination}")
	soundscaper_prepare_tracktion_delay("${source}" "${destination}")
	soundscaper_prepare_tracktion_filters("${source}" "${destination}")
	soundscaper_prepare_tracktion_pan("${source}" "${destination}")
	soundscaper_prepare_tracktion_routing_gain("${source}" "${destination}")
	soundscaper_prepare_tracktion_metronome("${source}" "${destination}")
	# A held BPM needs its original double precision across the whole segment.
	# The Bézier endpoints are floats and can shift a click on a long timeline.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_core/utilities/tracktion_Tempo.h"
		"a78f2961a868d3595c4a80599610c1fd1af1f29327722614e25ef53847b66664"
		"double bpm = nextTempoValid ? calcCurveBpm"
		"double bpm = nextTempoValid && currTempo.curve != 1.0f ? calcCurveBpm")

	# Complete the route change before recording. Otherwise its queued update
	# can stop and re-punch the very take that used the new route.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/playback/devices/tracktion_InputDevice.h"
		"9e3041acdd4712ce40f4b0701b74e43ed83f091d4fc2435422b5eed73e795ad7"
		"    void setRecordingEnabled (EditItemID, bool);"
		"    void setRecordingEnabled (EditItemID, bool);\n    void dispatchPendingRecordingRouting() { recordStatusUpdater.handleUpdateNowIfNeeded(); }")

	# A host can describe the enabled JUCE callback channels independently
	# of the names and indices of all physical inputs and outputs.
	set(wave_layout "modules/tracktion_engine/playback/devices/tracktion_WaveDeviceDescription.cpp")
	soundscaper_read_tracktion_source("${source}" "${wave_layout}"
		"6bd283d750704a1fa225e3f6239fc99595e7732a691878e1479305bac730d86d" code)
	string(REPLACE [=[
    if (initialiseFromCustomBehaviour (device, engine.getEngineBehaviour()))
    {
        // The host's describeWaveDevices result is authoritative — don't run
        // ensureFullChannelCoverage over it. Just refresh display names.
        refreshNamesInList (inputs,  deviceInputChannelNames,  true);
        refreshNamesInList (outputs, deviceOutputChannelNames, false);
        return;
    }
]=] [=[
    if (initialiseFromCustomBehaviour (device, engine.getEngineBehaviour()))
        return;
]=] changed "${code}")
	if(changed STREQUAL code)
		message(FATAL_ERROR "The Tracktion custom wave layout patch no longer matches")
	endif()
	string(REPLACE [=[
    if (wasInitialisedFromCustomBehaviour)
    {
        refreshNamesInList (inputs,  deviceInputChannelNames,  true);
        refreshNamesInList (outputs, deviceOutputChannelNames, false);
    }
    else
    {
        sanityCheckList();
    }
]=] [=[
    if (wasInitialisedFromCustomBehaviour)
        return false; // Rebuild the host layout when its active channel mask changes.

    sanityCheckList();
]=] code "${changed}")
	if(code STREQUAL changed)
		message(FATAL_ERROR "The Tracktion wave layout rescan patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${wave_layout}" CONTENT "${code}" @ONLY)

	# Let the host register platform devices through Tracktion's JUCE manager.
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/utilities/tracktion_EngineBehaviour.h"
		"fdea5d391c1bd6d5d2deb1b6950bb74bdb1ab9233797d2a2e3520a4110c5b6ee"
		"    /// In plugin builds, you might want to avoid adding the system audio devices"
		"    virtual void addHostAudioIODeviceTypes (juce::OwnedArray<juce::AudioIODeviceType>&) {}

    /// In plugin builds, you might want to avoid adding the system audio devices")
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/playback/tracktion_DeviceManager.cpp"
		"28f900c36a68f768706bad72ef7d65cac7ff2adc313f7aa0c2b047cab398696e"
		"    if (engine.getEngineBehaviour().addSystemAudioIODeviceTypes())"
		"    engine.getEngineBehaviour().addHostAudioIODeviceTypes (types);

    if (engine.getEngineBehaviour().addSystemAudioIODeviceTypes())")
endfunction()
