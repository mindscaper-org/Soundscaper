# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_midi_clip source destination)
	set(clips "modules/tracktion_engine/model/clips")
	set(header "${clips}/tracktion_MidiClip.h")
	soundscaper_read_tracktion_source("${source}" "${header}"
		"491306d60abc97ea80187df3c329723fabfdbe208997a2d35154d0aa63593d68" code)
	string(REPLACE "    LiveClipLevel getLiveClipLevel();" [=[
    LiveClipLevel getLiveClipLevel();
    PluginList* getPluginList() override { return soundscaperSynth.get(); }

private:
    std::unique_ptr<PluginList> soundscaperSynth;

public:]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion MIDI clip plug-in ownership patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${header}" CONTENT "${patched}" @ONLY)

	soundscaper_patch_tracktion_source("${source}" "${destination}" "${clips}/tracktion_MidiClip.cpp"
		"a2bbf974b56e3e809379f6f3300f77fcff81f4af2c3578b9cad7d91ad50aed6f"
		"    Clip::initialise();"
		[=[    Clip::initialise();

    if (state.getChildWithName ("SOUNDSCAPERMIDIFADES").isValid())
    {
        auto plugin = state.getChildWithName (IDs::PLUGIN);
        const auto plugins = std::count_if (state.begin(), state.end(),
                                            [] (const auto& child) { return child.hasType (IDs::PLUGIN); });
        if (plugins == 1 && plugin[IDs::type].toString() == "4osc")
        {
            soundscaperSynth = std::make_unique<PluginList> (edit);
            soundscaperSynth->setTrackAndClip (getTrack(), this);
            soundscaperSynth->initialise (state);
        }
    }]=])

	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-midi-clip-fade.inc"
		"${destination}/modules/tracktion_engine/playback/graph/soundscaper_midi_clip_fade.inc" COPYONLY)
endfunction()

function(soundscaper_patch_tracktion_midi_clip_graph input output)
	string(REPLACE [=[
std::unique_ptr<tracktion::graph::Node> createNodeForClip (Clip& clip, const TrackMuteState& trackMuteState,]=] [=[
#include "soundscaper_midi_clip_fade.inc"

std::unique_ptr<tracktion::graph::Node> createNodeForClip (Clip& clip, const TrackMuteState& trackMuteState,]=] code "${input}")
	string(REPLACE [=[
    if (auto midiClip = dynamic_cast<MidiClip*> (&clip))
        return createNodeForMidiClip (*midiClip, trackMuteState, params, role);]=] [=[
    if (auto midiClip = dynamic_cast<MidiClip*> (&clip))
    {
        auto node = createNodeForMidiClip (*midiClip, trackMuteState, params, role);
        if (node && params.includePlugins)
            if (auto plugins = midiClip->getPluginList())
            {
                for (auto plugin : *plugins)
                    plugin->initialiseFully();
                node = createPluginNodeForList (*plugins, &trackMuteState, std::move (node),
                                                params.processState.playHeadState, params);
                node = soundscaperApplyClipGain (*midiClip, midiClip->getEditTimeRange(), std::move (node), params);
                node = soundscaperMidiClipFades (*midiClip, std::move (node), params);
            }
        return node;
    }]=] patched "${code}")
	if(patched STREQUAL code OR code STREQUAL input)
		message(FATAL_ERROR "The Tracktion MIDI clip graph patch no longer matches")
	endif()
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()
