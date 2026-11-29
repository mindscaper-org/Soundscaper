# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_patch_tracktion_render_routing code output)
	string(REPLACE [=[
        // Skip submix children (they're built by their parent) and tracks with no TrackOutput
        if (auto output = getTrackOutput (*t))
        {
            if (output->getDestinationTrack() != nullptr)
                continue;
        }
        else
        {
            continue;
        }

        if (auto node = createNodeForTrack (*t, params))
            trackNodes.push_back (std::move (node));
]=] [=[
        // Submix children are built by their parent.
        const auto output = getTrackOutput (*t);
        if (output == nullptr || output->getDestinationTrack() != nullptr)
            continue;

        if (auto node = createNodeForTrack (*t, params))
        {
            // Match live playback: a disconnected track can still feed
            // sidechains and sends, but must not be audible in the mix.
            if (output->outputsToNone())
                trackNodes.push_back (makeNode<SinkNode> (std::move (node)));
            else
                trackNodes.push_back (std::move (node));
        }
]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion render routing patch no longer matches")
	endif()

	string(REPLACE [=[
std::unique_ptr<tracktion::graph::Node> createMasterFadeInOutNode (Edit& edit,
]=] [=[
std::unique_ptr<Node> createSoundscaperMainOutput (Edit& edit, PlayHeadState& playHeadState,
                                                   std::unique_ptr<Node> node, const CreateNodeParams& params)
{
    auto mastered = createMasterPluginsNode (edit, playHeadState, std::move (node), params);
    const auto bus = static_cast<int> (edit.state.getProperty ("soundscaperMainAuxBus", -1));
    if (bus >= 0)
        mastered = makeNode<ReturnNode> (std::move (mastered), bus);

    // Live playback uses discrete channels at the Main boundary. Delivery
    // matches the speaker interpretation of Soundscaper's offline output.
    return soundscaperMixSpeakers (std::move (mastered), edit.state.getProperty ("soundscaperMainSpeakerMix"),
                                   ! params.forRendering);
}

std::unique_ptr<tracktion::graph::Node> createMasterFadeInOutNode (Edit& edit,
]=] with_main "${patched}")
	if(with_main STREQUAL patched)
		message(FATAL_ERROR "The Tracktion Main output patch no longer matches")
	endif()
	string(REPLACE [=[
                node = createMasterPluginsNode (edit, playHeadState, std::move (node), params);
]=] [=[
                node = createSoundscaperMainOutput (edit, playHeadState, std::move (node), params);
]=] live_main "${with_main}")
	if(live_main STREQUAL with_main)
		message(FATAL_ERROR "The Tracktion playback Main output patch no longer matches")
	endif()
	string(REPLACE [=[
    auto node = std::unique_ptr<Node> (std::move (sumNode));
    node = createMasterPluginsNode (edit, playHeadState, std::move (node), params);
]=] [=[
    auto node = std::unique_ptr<Node> (std::move (sumNode));
    node = createSoundscaperMainOutput (edit, playHeadState, std::move (node), params);
]=] patched "${live_main}")
	if(patched STREQUAL live_main)
		message(FATAL_ERROR "The Tracktion render Main output patch no longer matches")
	endif()
	string(REPLACE [=[
                    if (incomingChannels > deviceChannels)
]=] [=[
                    const auto programmeChannels = static_cast<int> (edit.state.getProperty ("soundscaperMasterChannels", 2));
                    if (programmeChannels > 2 && programmeChannels <= 32 && deviceChannels > 0)
                        node = tracktion::graph::makeNode<ChannelRemappingNode> (std::move (node),
                                                                                 soundscaperMonitorChannelMap (programmeChannels, deviceChannels));
                    else if (incomingChannels > deviceChannels)
]=] with_monitor "${patched}")
	if(with_monitor STREQUAL patched)
		message(FATAL_ERROR "The Tracktion surround monitoring patch no longer matches")
	endif()
	set(patched "${with_monitor}")
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()
