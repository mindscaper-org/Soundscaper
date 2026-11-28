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
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()
