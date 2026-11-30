# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_clip_model source destination)
	# A sample-aligned translation of a clip does not change its duration.
	# Avoid dispatching a second position change for floating-point roundoff.
	set(clip_header "modules/tracktion_engine/model/clips/tracktion_Clip.h")
	soundscaper_read_tracktion_source("${source}" "${clip_header}"
		"e01e4bd07de729f4300ecfda606aad6c6b78a8bf13e064f637936fd0fa476dcf" code)
	string(REPLACE "    void setPosition (ClipPosition newPosition);"
		"    void setPosition (ClipPosition newPosition);\n    void setPositionForSampleMove (ClipPosition newPosition);\n    void setPositionPreservingGainFades (ClipPosition newPosition);" code "${code}")
	string(REPLACE "virtual TimeDuration getTail() const                  { return {}; }"
		"virtual TimeDuration getTail() const;" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${clip_header}" CONTENT "${code}" @ONLY)
	soundscaper_patch_tracktion_source("${source}" "${destination}"
		"modules/tracktion_engine/model/clips/tracktion_Clip.cpp"
		"842ef51ed376afccfc43b938a557fdbccdb76e11b6837333f199cb692e407c96"
		"void Clip::setStart (TimePosition newStart, bool preserveSync, bool keepLength)"
		[=[TimeDuration Clip::getTail() const
{
    const auto tail = static_cast<double> (state.getProperty ("soundscaperClipRackTail", 0.0));
    if (! std::isfinite (tail) || tail <= 0.0)
        return {};

    const auto available = std::max (0.0, (Edit::getMaximumEditEnd() - getPosition().getEnd()).inSeconds());
    return TimeDuration::fromSeconds (std::min ({ tail, available, 10.0 }));
}

void Clip::setPositionForSampleMove (ClipPosition newPosition)
{
    const auto newStart = newPosition.getStart();
    const auto newEnd = newPosition.getEnd();
    const auto currentLength = length.get();
    const auto currentEnd = clipStart.get() + currentLength;
    const auto timeScale = std::max ({ 1.0, currentEnd.inSeconds(), newEnd.inSeconds() });
    const auto tolerance = std::numeric_limits<double>::epsilon() * timeScale;

    if (newStart >= 0_tp && newEnd <= Edit::getMaximumEditEnd()
        && newPosition.offset >= 0_td && newPosition.offset == offset.get()
        && std::abs ((newPosition.getLength() - currentLength).inSeconds()) <= tolerance)
    {
        clipStart = newStart;
        return;
    }

    setPosition (newPosition);
}

void Clip::setStart (TimePosition newStart, bool preserveSync, bool keepLength)]=])
endfunction()

function(soundscaper_prepare_tracktion_split_fades source destination clip_owner clip_owner_code)
	set(fade_module "modules/tracktion_engine/model/clips")
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-split-fade.inc"
		"${destination}/${fade_module}/soundscaper_split_fade.inc" COPYONLY)

	string(REPLACE "namespace tracktion::inline engine {"
		"#include \"soundscaper_split_fade.inc\"\n\nnamespace tracktion::inline engine {"
		code "${clip_owner_code}")
	string(REPLACE "        auto newClipState = clip.state.createCopy();"
		"        const auto retainedFades = soundscaper_split_fade::capture (clip, time);\n        auto newClipState = clip.state.createCopy();"
		code "${code}")
	string(REPLACE [=[
            return newClip;
        }
    }

    return {};
}

bool containsAnyMIDIClips]=] [=[
            soundscaper_split_fade::store (clip, retainedFades);
            soundscaper_split_fade::store (*newClip, retainedFades);
            return newClip;
        }
    }

    return {};
}

bool containsAnyMIDIClips]=] code "${code}")
	# Range removal should retain the original gain at every surviving media
	# sample, including when it removes the whole fade at one clip edge.
	string(REPLACE [=[
        if (auto newClip = split (c, range.getStart()))
        {
            newClip->setStart (range.getEnd(), true, false);
            c.setEnd (range.getStart(), true);
            c.deselect();

            newClips.add (newClip);
]=] [=[
        const auto retainedFades = soundscaper_split_fade::capture (c);
        if (auto newClip = split (c, range.getStart()))
        {
            newClip->setStart (range.getEnd(), true, false);
            c.setEnd (range.getStart(), true);
            c.deselect();
            soundscaper_split_fade::store (c, retainedFades);
            soundscaper_split_fade::store (*newClip, retainedFades);

            newClips.add (newClip);
]=] code "${code}")
	string(REPLACE [=[
        c.trimAwayOverlap (range);

        // A range ending a rounding error inside the clip would otherwise leave a sliver of it behind
        if (c.getPosition().getLength() < Clip::minimumLength)
            c.removeFromParent();
]=] [=[
        const auto retainedFades = soundscaper_split_fade::capture (c);
        c.trimAwayOverlap (range);

        // A range ending a rounding error inside the clip would otherwise leave a sliver of it behind
        if (c.getPosition().getLength() < Clip::minimumLength)
            c.removeFromParent();
        else if (c.getPosition().time != pos.time)
            soundscaper_split_fade::store (c, retainedFades);
]=] code "${code}")
	string(REPLACE "bool containsAnyMIDIClips (const ClipOwner& co)"
		[=[void Clip::setPositionPreservingGainFades (ClipPosition newPosition)
{
    const auto previous = getPosition();
    const auto retainedFades = soundscaper_split_fade::capture (*this);
    setPosition (newPosition);
    soundscaper_split_fade::store (*this, retainedFades, previous.getStart() - previous.offset);
}

bool containsAnyMIDIClips (const ClipOwner& co)]=] code "${code}")
	soundscaper_patch_tracktion_split_stretch_owner("${code}" code)
	string(REPLACE [=[
        edit.createNewItemID().writeID (newClipState, nullptr);
        assignNewIDsToAutomationCurveModifiers (clip.edit, newClipState);]=] [=[
        edit.createNewItemID().writeID (newClipState, nullptr);
        if (newClipState.hasType (IDs::MIDICLIP) && clip.getPluginList() != nullptr)
            for (auto child : newClipState)
                if (child.hasType (IDs::PLUGIN))
                    edit.createNewItemID().writeID (child, nullptr);
        assignNewIDsToAutomationCurveModifiers (clip.edit, newClipState);]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${clip_owner}" CONTENT "${code}" @ONLY)

	set(node_builder "modules/tracktion_engine/playback/graph/tracktion_EditNodeBuilder.cpp")
	soundscaper_read_tracktion_source("${source}" "${node_builder}"
		"cfedd6c5667ba443db2df4d3ea970848b8884c371c746c15a95bc8754414c28c" code)
	string(REPLACE "#define USE_DYNAMIC_OFFSET_CONTAINER_CLIP 1"
		"#include \"../../model/clips/soundscaper_split_fade.inc\"\n\n#define USE_DYNAMIC_OFFSET_CONTAINER_CLIP 1"
		code "${code}")
	string(REPLACE [=[
    if (fIn > 0_td || fOut > 0_td)
    {
        const bool speedIn = clip.getFadeInBehaviour() == AudioClipBase::speedRamp && fIn > 0_td;
        const bool speedOut = clip.getFadeOutBehaviour() == AudioClipBase::speedRamp && fOut > 0_td;

        auto pos = toTime (clipTimeRangeToUse, clip.edit.tempoSequence);
        node = makeNode<FadeInOutNode> (std::move (node), params.processState,
                                        speedIn ? TimeRange (pos.getStart(), pos.getStart() + juce::jmin (TimeDuration::fromSeconds (0.003), fIn))
                                                : TimeRange (pos.getStart(), pos.getStart() + fIn),
                                        speedOut ? TimeRange (pos.getEnd() - juce::jmin (TimeDuration::fromSeconds (0.003), fOut), pos.getEnd())
                                                 : TimeRange (pos.getEnd() - fOut, pos.getEnd()),
                                        clip.getFadeInType(), clip.getFadeOutType(),
                                        true);]=] [=[
    const auto retained = soundscaper_split_fade::read (clip);
    if (fIn > 0_td || fOut > 0_td || retained.fadeIn || retained.fadeOut)
    {
        const bool speedIn = clip.getFadeInBehaviour() == AudioClipBase::speedRamp && fIn > 0_td;
        const bool speedOut = clip.getFadeOutBehaviour() == AudioClipBase::speedRamp && fOut > 0_td;

        auto pos = toTime (clipTimeRangeToUse, clip.edit.tempoSequence);
        const auto mediaOrigin = toDuration (pos.getStart() - clip.getPosition().offset);
        const auto fadeIn = retained.fadeIn ? *retained.fadeIn + mediaOrigin
                                           : TimeRange (pos.getStart(), speedIn ? juce::jmin (TimeDuration::fromSeconds (0.003), fIn) : fIn);
        const auto fadeOut = retained.fadeOut ? *retained.fadeOut + mediaOrigin
                                              : TimeRange (pos.getEnd() - (speedOut ? juce::jmin (TimeDuration::fromSeconds (0.003), fOut) : fOut), pos.getEnd());
        node = makeNode<FadeInOutNode> (std::move (node), params.processState, fadeIn, fadeOut,
                                        clip.getFadeInType(), clip.getFadeOutType(),
                                        true, retained.inExponent, retained.outExponent);]=] code "${code}")
	soundscaper_patch_tracktion_split_stretch_graph("${code}" code)
	soundscaper_patch_tracktion_render_routing("${code}" code)
	soundscaper_patch_tracktion_routing_gain("${code}" code)
	soundscaper_patch_tracktion_wave_rate_graph("${code}" code)
	set(clip_plugins "    // Plugins\n    if (params.includePlugins)\n    {\n        if (auto pluginList = clip.getPluginList())")
	string(REPLACE "    }\n\n${clip_plugins}"
		"    }\n\n    if (auto* wave = dynamic_cast<WaveNode*> (node.get()))\n        wave->setSoundscaperWarp (clip.state);\n\n${clip_plugins}" code "${code}")
	soundscaper_patch_tracktion_clip_rack_graph("${code}" code)
	soundscaper_patch_tracktion_midi_clip_graph("${code}" code)
	string(REPLACE "std::move (finalNode), audibleTimeToUpdate);"
		"std::move (finalNode), audibleTimeToUpdate, epc.transport);" code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${node_builder}" CONTENT "${code}" @ONLY)
endfunction()
