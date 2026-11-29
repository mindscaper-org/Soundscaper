# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_midi_clip source destination)
	set(clips "modules/tracktion_engine/model/clips")
	set(header "${clips}/tracktion_MidiClip.h")
	soundscaper_read_tracktion_source("${source}" "${header}"
		"491306d60abc97ea80187df3c329723fabfdbe208997a2d35154d0aa63593d68" code)
	string(REPLACE "    LiveClipLevel getLiveClipLevel();" [=[
    LiveClipLevel getLiveClipLevel();
    PluginList* getPluginList() override { return soundscaperPlugins.get(); }
    const juce::OwnedArray<MidiList>& getSoundscaperMidiChannels() const { return soundscaperChannels; }

private:
    void initialiseSoundscaperMidi();
    juce::OwnedArray<MidiList> soundscaperChannels;
    std::unique_ptr<PluginList> soundscaperPlugins;

public:]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion MIDI clip plug-in ownership patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${header}" CONTENT "${patched}" @ONLY)

	soundscaper_patch_tracktion_source("${source}" "${destination}" "${clips}/tracktion_MidiClip.cpp"
		"a2bbf974b56e3e809379f6f3300f77fcff81f4af2c3578b9cad7d91ad50aed6f"
		"void MidiClip::initialise()\n{\n    Clip::initialise();"
		[=[void MidiClip::initialiseSoundscaperMidi()
{
    if (! state.getChildWithName ("SOUNDSCAPERMIDIFADES").isValid())
        return;

    std::vector<juce::ValueTree> channels;
    for (auto child : state)
        if (child.hasType ("SOUNDSCAPERMIDICHANNEL"))
        {
            auto sequence = child.getChildWithName (IDs::SEQUENCE);
            if (! sequence.isValid() || channels.size() == 15)
                return;
            channels.push_back (sequence);
        }

    const auto synths = channels.size() + 1;
    size_t pluginCount = 0;
    for (auto child : state)
        if (child.hasType (IDs::PLUGIN))
        {
            if (pluginCount++ < synths && child[IDs::type].toString() != "4osc")
                return;
        }

    if (pluginCount < synths || (pluginCount > synths && ! state.hasProperty ("soundscaperClipRackTail")))
        return;

    for (auto& sequence : channels)
        soundscaperChannels.add (new MidiList (sequence, getUndoManager()));

    soundscaperPlugins = std::make_unique<PluginList> (edit);
    soundscaperPlugins->setTrackAndClip (getTrack(), this);
    soundscaperPlugins->initialise (state);
}

void MidiClip::initialise()
{
    Clip::initialise();
    initialiseSoundscaperMidi();]=])

	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-midi-clip-graph.inc"
		"${destination}/modules/tracktion_engine/playback/graph/soundscaper_midi_clip_graph.inc" COPYONLY)
	soundscaper_prepare_tracktion_midi_panic("${source}" "${destination}")
endfunction()

function(soundscaper_prepare_tracktion_midi_panic source destination)
	set(plugin "modules/tracktion_engine/plugins/effects/tracktion_FourOscPlugin.cpp")
	soundscaper_read_tracktion_source("${source}" "${plugin}"
		"4d7e223dce1da9c9a1cceea489c67061097022be68e3706b207cfc490432f237" original)
	string(REPLACE [=[
    controllerValues[controllerNumber] = float (controllerValue) / 127.0f;
]=] [=[
    controllerValues[controllerNumber] = float (controllerValue) / 127.0f;

    // Converted clips give each MIDI channel its own oscillator instance.
    if (controllerNumber == 120 && bool (state.getProperty ("soundscaperMidiPanic", false)))
        turnOffAllVoices (false);
]=] code "${original}")
	string(REPLACE [=[
    setCurrentPlaybackSampleRate (info.sampleRate);
]=] [=[
    setCurrentPlaybackSampleRate (info.sampleRate);

    if (bool (state.getProperty ("soundscaperMidiPanic", false)))
        setMinimumRenderingSubdivisionSize (1, true);
]=] patched "${code}")
	if(code STREQUAL original OR patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion All Sound Off patch no longer matches")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${plugin}" CONTENT "${patched}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_midi_clip_graph input output)
	string(REPLACE [=[
                                                               const CreateNodeParams& params, ClipRole role)
{
    CRASH_TRACER
    const bool generateMPE = clip.getMPEMode();]=] [=[
                                                               const CreateNodeParams& params, ClipRole role,
                                                               MidiList* extraSequence = nullptr, EditItemID extraID = {})
{
    CRASH_TRACER
    auto& sourceSequence = extraSequence != nullptr ? *extraSequence : clip.getSequence();
    const auto nodeID = extraSequence != nullptr ? extraID : clip.itemID;
    const bool generateMPE = clip.getMPEMode();]=] code "${input}")
	string(REPLACE "clip.getMidiChannel().getChannelNumber(), 1);"
		"sourceSequence.getMidiChannel().getChannelNumber(), 1);" code "${code}")
	string(REPLACE "clip.getSequence().exportToPlaybackMidiSequence (clip, timeBase, generateMPE)"
		"sourceSequence.exportToPlaybackMidiSequence (clip, timeBase, generateMPE)" code "${code}")
	string(REPLACE [=[
                                                 clip.itemID,
                                                 clip.getQuantisation(),]=] [=[
                                                 nodeID,
                                                 clip.getQuantisation(),]=] code "${code}")
	string(REPLACE "    sequences.emplace_back (clip.getSequenceLooped().exportToPlaybackMidiSequence (clip, timeBase, generateMPE));"
		[=[    if (extraSequence == nullptr)
        sequences.emplace_back (clip.getSequenceLooped().exportToPlaybackMidiSequence (clip, timeBase, generateMPE));
    else
    {
        auto loop = clip.isLooping() ? clip.createSequenceLooped (sourceSequence) : nullptr;
        sequences.emplace_back ((loop ? *loop : sourceSequence).exportToPlaybackMidiSequence (clip, timeBase, generateMPE));
    }]=] code "${code}")
	string(REPLACE [=[
                                      clip.itemID,
                                      [&trackMuteState]]=] [=[
                                      nodeID,
                                      [&trackMuteState]]=] code "${code}")
	string(REPLACE [=[
                                                                 tracktion::graph::PlayHeadState&, const CreateNodeParams&);

std::unique_ptr<tracktion::graph::Node> createPluginNodeForTrack]=] [=[
                                                                 tracktion::graph::PlayHeadState&, const CreateNodeParams&, int firstPlugin = 0);

std::unique_ptr<Node> createNodeForPlugin (Plugin&, const TrackMuteState*, std::unique_ptr<Node>, const CreateNodeParams&);

std::unique_ptr<tracktion::graph::Node> createPluginNodeForTrack]=] code "${code}")
	string(REPLACE [=[
                                                                 tracktion::graph::PlayHeadState& playHeadState, const CreateNodeParams& params)
{
    for (auto p : list)
    {]=] [=[
                                                                 tracktion::graph::PlayHeadState& playHeadState, const CreateNodeParams& params,
                                                                 int firstPlugin)
{
    for (int index = firstPlugin; index < list.size(); ++index)
    {
        auto* p = list[index];]=] code "${code}")
	string(REPLACE [=[
std::unique_ptr<tracktion::graph::Node> createNodeForClip (Clip& clip, const TrackMuteState& trackMuteState,]=] [=[
#include "soundscaper_midi_clip_graph.inc"

std::unique_ptr<tracktion::graph::Node> createNodeForClip (Clip& clip, const TrackMuteState& trackMuteState,]=] code "${code}")
	string(REPLACE [=[
    if (auto midiClip = dynamic_cast<MidiClip*> (&clip))
        return createNodeForMidiClip (*midiClip, trackMuteState, params, role);]=] [=[
    if (auto midiClip = dynamic_cast<MidiClip*> (&clip))
        return createNodeForSoundscaperMidiClip (*midiClip, trackMuteState, params, role);]=] patched "${code}")
	if(patched STREQUAL code OR code STREQUAL input)
		message(FATAL_ERROR "The Tracktion MIDI clip graph patch no longer matches")
	endif()
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()
