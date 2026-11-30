# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_plugin_reset source destination)
	set(plugin_node "modules/tracktion_engine/playback/graph/tracktion_PluginNode.cpp")
	soundscaper_read_tracktion_source("${source}" "${plugin_node}"
		"160639af7e01a5698cc320114fb6da5c906f4f4e150c9a819acd74d2435a9699" code)
	string(REPLACE [=[
    static bool shouldUseFineGrainAutomation (Plugin& p)
]=] [=[
    const juce::Identifier soundscaperResetOnPlayheadJump ("soundscaperResetOnPlayheadJump");
    const juce::Identifier soundscaperRackId ("soundscaperRackId");

    static bool shouldUseFineGrainAutomation (Plugin& p)
]=] code "${code}")
	string(REPLACE [=[
    bool isAllNotesOff = inputBuffers.midi.isAllNotesOff || playHeadState.didPlayheadJump();
]=] [=[
    const auto playheadJumped = playHeadState.didPlayheadJump();
    bool isAllNotesOff = inputBuffers.midi.isAllNotesOff || playheadJumped;

    if (! isRendering && playheadJumped && plugin->state.hasProperty (soundscaperResetOnPlayheadJump))
        plugin->reset();
]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion plug-in transport reset patch no longer matches")
	endif()
	# Editor rack inserts apply their render boundary to incoming samples. They
	# do not consume Tracktion's latency-shifted plug-in automation clock.
	string(REPLACE "             editTime + automationAdjustmentTime,"
		"             plugin->state.hasProperty (soundscaperRackId) ? editTime : editTime + automationAdjustmentTime,"
		code "${patched}")
	if(code STREQUAL patched)
		message(FATAL_ERROR "The Tracktion rack input clock patch no longer matches")
	endif()
	string(REPLACE [=[
    return { &destBuffer,
             0, destBuffer.getNumSamples(),
]=] [=[
    PluginRenderContext context { &destBuffer,
             0, destBuffer.getNumSamples(),
]=] patched "${code}")
	string(REPLACE [=[
             isRendering, canProcessBypassed };
}
]=] [=[
             isRendering, canProcessBypassed };
    if (plugin->state.hasProperty ("soundscaperPitchGuideRate"))
        context.soundscaperInputLatency = TimeDuration::fromSamples (
            std::max (0, getNodeProperties().latencyNumSamples - latencyNumSamples), sampleRate);
    return context;
}
]=] code "${patched}")
	if(code STREQUAL patched)
		message(FATAL_ERROR "The Tracktion pitch guide input clock patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${plugin_node}" CONTENT "${code}" @ONLY)

	set(plugin_header "modules/tracktion_engine/plugins/tracktion_Plugin.h")
	soundscaper_read_tracktion_source("${source}" "${plugin_header}"
		"0d47104e8ba2555f55e939e3292e5ac308ba548f56a088ac87714b0c29e9bf9b" code)
	string(REPLACE "    TimeRange editTime;" [=[
    TimeRange editTime;

    /** Delay already applied to the audio arriving at a Soundscaper MIDI-guided insert. */
    TimeDuration soundscaperInputLatency {};
]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion pitch guide render context patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${plugin_header}" CONTENT "${patched}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_clip_rack_tail input output)
	string(REPLACE
		"TimeDuration AudioClipBase::getTail() const  { return araProxy != nullptr ? araProxy->getTail() : TimeDuration(); }"
		[=[TimeDuration AudioClipBase::getTail() const
{
    const auto araTail = araProxy != nullptr ? araProxy->getTail() : TimeDuration();
    return std::max (araTail, Clip::getTail());
}]=] code "${input}")
	if(code STREQUAL input)
		message(FATAL_ERROR "The Tracktion clip rack tail patch no longer matches")
	endif()
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_clip_rack_graph input output)
	# Only converted clip racks receive already-faded source audio.
	string(REPLACE [=[
        wave->setSoundscaperWarp (clip.state);

    // Plugins
    if (params.includePlugins)
    {
        if (auto pluginList = clip.getPluginList())]=] [=[
        wave->setSoundscaperWarp (clip.state);

    node = soundscaperApplyClipGain (clip, clipTimeRangeToUse, std::move (node), params);

    const bool fadeBeforeRack = role != ClipRole::launcher && clip.state.hasProperty ("soundscaperClipRackTail");
    if (fadeBeforeRack)
        node = createFadeNodeForClip (clip, clipTimeRangeToUse, std::move (node), params);

    // Plugins
    if (params.includePlugins)
    {
        if (auto pluginList = clip.getPluginList())]=] code "${input}")
	if(code STREQUAL input)
		message(FATAL_ERROR "The Tracktion clip rack graph patch no longer matches")
	endif()
	string(REPLACE [=[
    // Create FadeInOutNode
    if (role != ClipRole::launcher)
        node = createFadeNodeForClip (clip, clipTimeRangeToUse]=] [=[
    // Create FadeInOutNode
    if (role != ClipRole::launcher && ! fadeBeforeRack)
        node = createFadeNodeForClip (clip, clipTimeRangeToUse]=] code "${code}")
	string(REPLACE "combiner->addInput (std::move (clipNode), timeRange);"
		"combiner->addInput (std::move (clipNode), timeRange, ! clip->state.hasProperty (\"soundscaperClipRackTail\"));" code "${code}")
	string(REPLACE "clipEntries.push_back ({ std::move (clipNode), timeRange });"
		"clipEntries.push_back ({ std::move (clipNode), timeRange, ! clip->state.hasProperty (\"soundscaperClipRackTail\") });" code "${code}")
	string(REPLACE "        TimeRange timeRange;\n    };\n\n    std::vector<ClipNodeEntry>"
		"        TimeRange timeRange;\n        bool allowDefaultDecay;\n    };\n\n    std::vector<ClipNodeEntry>" code "${code}")
	string(REPLACE "combiner->addInput (std::move (e.node), e.timeRange);"
		"combiner->addInput (std::move (e.node), e.timeRange, e.allowDefaultDecay);" code "${code}")
	# A polarity insert changes the sign of the incoming channels without
	# introducing a stereo conversion before the strip's own panning stage.
	string(REPLACE "    const int pluginInputChannels = mainInputBus.getNumChannels();" [=[
    const bool preserveChannels = plugin.state.getProperty ("soundscaperPreserveChannels", false);
    const int pluginInputChannels = preserveChannels ? incomingChannels : mainInputBus.getNumChannels();]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion plug-in channel preservation patch no longer matches")
	endif()
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()

function(soundscaper_prepare_tracktion_clip_combiner source destination)
	set(directory "modules/tracktion_engine/playback/graph")
	set(relative "${directory}/tracktion_CombiningNode.h")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"29505f56f013019624fd3c3b872d605cddda8e9dfcad7b51361dd99f9e61638f" code)
	string(REPLACE "void addInput (std::unique_ptr<Node>, TimeRange);"
		"void addInput (std::unique_ptr<Node>, TimeRange, bool allowDefaultDecay = true);" code "${code}")
	string(REPLACE "void addInput (std::unique_ptr<Node>, BeatRange);"
		"void addInput (std::unique_ptr<Node>, BeatRange, bool allowDefaultDecay = true);" code "${code}")
	string(REPLACE "    choc::buffer::ChannelArrayBuffer<float> tempAudioBuffer;"
		"    choc::buffer::ChannelArrayBuffer<float> tempAudioBuffer, remapAudioBuffer;" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)

	set(relative "${directory}/tracktion_CombiningNode.cpp")
	soundscaper_read_tracktion_source("${source}" "${relative}"
		"43d1a78c47cc59820c03006bacbff18d9dfcc68627024e7820abd949f53636ac" code)
	string(REPLACE "CombiningNode::addInput (std::unique_ptr<Node> input, TimeRange time)"
		"CombiningNode::addInput (std::unique_ptr<Node> input, TimeRange time, bool allowDefaultDecay)" code "${code}")
	string(REPLACE "addInput (std::move (input), toBeats (*getProcessState().getTempoSequence(), time));"
		"addInput (std::move (input), toBeats (*getProcessState().getTempoSequence(), time), allowDefaultDecay);" code "${code}")
	string(REPLACE "CombiningNode::addInput (std::unique_ptr<Node> input, BeatRange beatRange)"
		"CombiningNode::addInput (std::unique_ptr<Node> input, BeatRange beatRange, bool allowDefaultDecay)" code "${code}")
	string(REPLACE "    beatRange = BeatRange (beatRange.getStart(), beatRange.getLength() + combining_node_utils::decayTimeAllowance);"
		[=[    // The converted rack supplies its exact tail. A bare WaveNode needs none.
    if (allowDefaultDecay && dynamic_cast<WaveNode*> (input.get()) == nullptr)
        beatRange = BeatRange (beatRange.getStart(), beatRange.getLength() + combining_node_utils::decayTimeAllowance);]=] code "${code}")
	# Clip graphs share scratch storage. A remapper needs a separate output view
	# because it may add to one plane while still reading that plane as input.
	string(REPLACE [=[
    void prepareToPlay (const tracktion::graph::PlaybackInitialisationInfo& info,
                        choc::buffer::ChannelArrayView<float> view)
    {
        auto info2 = info;
        info2.allocateAudioBuffer = [view] (choc::buffer::Size size) -> tracktion::graph::NodeBuffer
                                    {
                                        jassert (size.numFrames == view.getNumFrames());
                                        jassert (size.numChannels <= view.getNumChannels());

                                        return { view.getFirstChannels (size.numChannels), {} };
                                    };
        info2.deallocateAudioBuffer = nullptr;

        for (auto n : nodesToProcess)
            n->initialise (info2);
    }
]=] [=[
    bool usesChannelRemapping() const
    {
        return std::any_of (nodesToProcess.begin(), nodesToProcess.end(), [] (auto* n)
        {
            return dynamic_cast<ChannelRemappingNode*> (n) != nullptr;
        });
    }

    void prepareToPlay (const tracktion::graph::PlaybackInitialisationInfo& info,
                        choc::buffer::ChannelArrayView<float> view,
                        choc::buffer::ChannelArrayView<float> alternate)
    {
        auto info2 = info;
        info2.deallocateAudioBuffer = nullptr;

        for (auto* n : nodesToProcess)
        {
            const auto remaps = dynamic_cast<ChannelRemappingNode*> (n) != nullptr;
            if (remaps)
                std::swap (view, alternate);

            info2.allocateAudioBuffer = [view, remaps] (choc::buffer::Size size) -> tracktion::graph::NodeBuffer
            {
                jassert (size.numFrames == view.getNumFrames());
                jassert (size.numChannels <= view.getNumChannels());
                auto output = view.getFirstChannels (size.numChannels);
                if (remaps)
                    output.clear();

                return { output, {} };
            };
            n->initialise (info2);
        }
    }
]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion clip channel remapping workspace patch no longer matches")
	endif()
	string(REPLACE [=[
    for (auto& i : inputs)
    {
        i->prepareToPlay (info, tempAudioBuffer.getView());
]=] [=[
    if (std::any_of (inputs.begin(), inputs.end(), [] (auto* i) { return i->usesChannelRemapping(); }))
        remapAudioBuffer.resize (tempAudioBuffer.getSize());

    for (auto& i : inputs)
    {
        i->prepareToPlay (info, tempAudioBuffer.getView(), remapAudioBuffer.getView());
]=] code "${patched}")
	string(REPLACE "    size_t size = tempAudioBuffer.getView().data.getBytesNeeded (tempAudioBuffer.getSize());"
		"    size_t size = tempAudioBuffer.getView().data.getBytesNeeded (tempAudioBuffer.getSize())\n                + remapAudioBuffer.getView().data.getBytesNeeded (remapAudioBuffer.getSize());" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${relative}" CONTENT "${code}" @ONLY)
endfunction()
