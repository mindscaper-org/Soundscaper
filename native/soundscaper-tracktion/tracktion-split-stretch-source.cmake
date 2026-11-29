# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_stretch_segments source destination)
	set(clips "modules/tracktion_engine/model/clips")
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-split-stretch.inc"
		"${destination}/${clips}/soundscaper_split_stretch.inc" COPYONLY)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-working-clock.inc"
		"${destination}/${clips}/soundscaper_working_clock.inc" COPYONLY)
	set(list "${clips}/tracktion_AudioSegmentList.cpp")
	soundscaper_read_tracktion_source("${source}" "${list}"
		"f773c4e0a8f312e59d44e779a6edc630237c4de43779f145d675fa6973e5ff44" code)
	soundscaper_include_tracktion_stretch_span("${code}" code)
	string(REPLACE "#include \"soundscaper_split_stretch.inc\""
		"#include \"soundscaper_split_stretch.inc\"\n#include \"soundscaper_working_clock.inc\"" code "${code}")
	string(REPLACE "    auto clipPos = clip.getPosition();\n\n    if (clip.isLooping())"
		[=[    const auto period = soundscaper_split_stretch::loopPeriod (clip);
    const auto clipPos = soundscaper_split_stretch::proxyWindow (clip).value_or (clip.getPosition());

    if (clip.isLooping() && ! period)]=] code "${code}")
	string(REPLACE "        seg.transpose    = getPitchAt (clipPos.getStart() + 0.0001s);"
		[=[        if (period || soundscaper_working_clock::requestedRate (clip) > 0.0)
        {
            seg.startSample = juce::jlimit ((SampleCount) 0, wi.lengthInSamples, toSamples (clipPos.getOffset(), rate));
            seg.lengthSample = juce::jlimit ((SampleCount) 0, wi.lengthInSamples - seg.startSample,
                                            toSamples (clipPos.getLength(), rate));
        }

        seg.transpose    = getPitchAt (clipPos.getStart() + 0.0001s);]=] code "${code}")
	string(REPLACE "    auto clipPos = clip.getPosition();"
		"    const auto clipPos = soundscaper_split_stretch::read (clip).value_or (clip.getPosition());"
		code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${list}" CONTENT "${code}" @ONLY)
endfunction()

function(soundscaper_include_tracktion_stretch_span input output)
	string(REPLACE "namespace tracktion::inline engine {"
		"#include \"soundscaper_split_stretch.inc\"\n\nnamespace tracktion::inline engine {"
		code "${input}")
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_split_stretch_owner input output)
	soundscaper_include_tracktion_stretch_span("${input}" code)
	string(REPLACE "        const auto retainedFades = soundscaper_split_fade::capture (clip, time);"
		"        const auto stretchSpan = soundscaper_split_stretch::capture (clip);\n        const auto retainedFades = soundscaper_split_fade::capture (clip, time);"
		code "${code}")
	string(REPLACE "            // special case for waveaudio clips that may have fade in/out"
		[=[            soundscaper_split_stretch::store (clip, stretchSpan);
            soundscaper_split_stretch::store (*newClip, stretchSpan);

            // special case for waveaudio clips that may have fade in/out]=] code "${code}")
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_split_stretch_proxy input output)
	soundscaper_include_tracktion_stretch_span("${input}" code)
	# Share the pristine source window across surviving ranges or loop repeats.
	string(REPLACE [=[
    if (renderTimestretched)
        return TemporaryFileManager::getFileForCachedClipRender (*this, getProxyHash());]=] [=[
    if (renderTimestretched)
    {
        const auto hash = getProxyHash();
		if (const auto span = soundscaper_split_stretch::proxyWindow (*this))
            return TemporaryFileManager::getFileForCachedFileRender (edit, soundscaper_split_stretch::cacheKey (hash, *span));

        return TemporaryFileManager::getFileForCachedClipRender (*this, hash);
    }]=] code "${code}")
	string(REPLACE "    p->clipTime = getEditTimeRange();"
		[=[    if (const auto span = soundscaper_split_stretch::proxyWindow (*this))
        p->clipTime = span->time;
    else
        p->clipTime = getEditTimeRange();]=] code "${code}")
	string(REPLACE "    auto clipPos = getPosition();\n\n    HashCode hash = getHash()"
		"    const auto clipPos = soundscaper_split_stretch::proxyWindow (*this).value_or (getPosition());\n\n    HashCode hash = getHash()"
		code "${code}")
	set(${output} "${code}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_split_stretch_graph input output)
	string(REPLACE "#include \"../../model/clips/soundscaper_split_fade.inc\""
		"#include \"../../model/clips/soundscaper_split_fade.inc\"\n#include \"../../model/clips/soundscaper_split_stretch.inc\""
		code "${input}")
	string(REPLACE "        TimeDuration nodeOffset;\n        double speed ="
		"        auto nodeOffset = soundscaper_split_stretch::offsetInProxy (clip);\n        double speed ="
		code "${code}")
	string(REPLACE "        if (! clip.usesTimeStretchedProxy())"
		[=[        if (soundscaper_split_stretch::loopPeriod (clip))
        {
            nodeOffset = clip.getPosition().getOffset();
            loopRange = { {}, clip.getLoopLength() };
            speed = soundscaper_split_stretch::loopPlaybackRate (clip);
        }
        else if (! clip.usesTimeStretchedProxy())]=] code "${code}")
	string(REPLACE "        double speed = 1.0;"
		"        double speed = soundscaper_split_stretch::playbackRate (clip);"
		code "${code}")
	set(${output} "${code}" PARENT_SCOPE)
endfunction()
