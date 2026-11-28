# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_transport source destination)
	set(playback "modules/tracktion_engine/playback")
	set(transport "${playback}/tracktion_TransportControl.cpp")
	soundscaper_read_tracktion_source("${source}" "${transport}"
		"07f46651b67377e32bd962204c27e3f1fe57e819f21cde4e65e1f884d35eb6c0" code)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-transport-loop.inc"
		"${destination}/${playback}/soundscaper_transport_loop.inc" COPYONLY)
	string(REPLACE "namespace tracktion::inline engine {"
		"#include \"soundscaper_transport_loop.inc\"\n\nnamespace tracktion::inline engine {" code "${code}")

	# Preserve an explicitly chosen recording start sample even within the first 5 ms.
	string(REPLACE [=[
                else
                {
                    if (abs (transportState->startTime) < 0.005s)
                        transportState->startTime = 0s;
                }
]=] "" code "${code}")

	# The application admits short-loop playback only on explicit request.
	# Use the effective loop state for the graph without rewriting the Edit's marks.
	string(REPLACE [=[
        if (looping)
        {
            const auto cursorPos = position.get();]=] [=[
        const auto loopPlayback = soundscaperPlaybackLoops (*this);
        if (loopPlayback)
        {
            const auto cursorPos = position.get();]=] code "${code}")
	string(REPLACE [=[
            if (transportState->endTime < transportState->startTime + 0.01s)
            {
                engine.getUIBehaviour().showWarningMessage (TRANS("Can't play in loop mode unless the in/out markers are further apart"));
                return;
            }
]=] "" code "${code}")
	string(REPLACE "playHeadWrapper->play ({ transportState->startTime, transportState->endTime }, looping);"
		"playHeadWrapper->play ({ transportState->startTime, transportState->endTime }, loopPlayback);" code "${code}")
	string(REPLACE "        if (looping)\n        {\n            auto lr = getLoopRange();"
		"        if (soundscaperPlaybackLoops (*this))\n        {\n            auto lr = getLoopRange();" code "${code}")
	string(REPLACE "    if (isPlaying() && looping)"
		"    if (isPlaying() && soundscaperPlaybackLoops (*this))" code "${code}")
	string(REPLACE "        if (! looping || isPlaying())"
		"        if (! soundscaperPlaybackLoops (*this) || isPlaying())" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${transport}" CONTENT "${code}" @ONLY)
endfunction()
