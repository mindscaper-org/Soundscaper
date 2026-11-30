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

    // A converted score can use sixteen channels on each of its 256 SMF ports.
    constexpr size_t maximumExtraChannels = 256 * 16 - 1;
    std::vector<juce::ValueTree> channels;
    for (auto child : state)
        if (child.hasType ("SOUNDSCAPERMIDICHANNEL"))
        {
            auto sequence = child.getChildWithName (IDs::SEQUENCE);
            if (! sequence.isValid() || channels.size() == maximumExtraChannels)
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
	soundscaper_prepare_tracktion_midi_note_stops("${source}" "${destination}")
	soundscaper_prepare_tracktion_midi_handoffs("${source}" "${destination}")
endfunction()

function(soundscaper_prepare_tracktion_midi_note_stops source destination)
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

    if (bool (state.getProperty ("soundscaperMidiPanic", false))
        || bool (state.getProperty ("soundscaperMidiSwitches", false)))
        setMinimumRenderingSubdivisionSize (1, true);
]=] exact "${code}")
	string(REPLACE [=[
    void noteStopped (bool allowTailOff) override
    {
        if (allowTailOff)
]=] [=[
    void noteStopped (bool allowTailOff) override
    {
        // A converted mono key handoff can end one voice while others stay held.
        const bool switched = currentlyPlayingNote.noteOffVelocity.as7BitInt() == 127
                              && bool (synth.state.getProperty ("soundscaperMidiSwitches", false));
        if (allowTailOff && ! switched)
]=] patched "${exact}")
	if(code STREQUAL original OR exact STREQUAL code OR patched STREQUAL exact)
		message(FATAL_ERROR "The Tracktion MIDI note stop patches no longer match")
	endif()
	soundscaper_patch_tracktion_midi_pitch("${source}" "${destination}" "${patched}" pitch)
	soundscaper_patch_tracktion_midi_oscillator_phase("${source}" "${destination}" "${pitch}" deterministic)
	file(CONFIGURE OUTPUT "${destination}/${plugin}" CONTENT "${deterministic}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_midi_oscillator_phase source destination input output)
	set(oscillators "modules/tracktion_engine/utilities/tracktion_Oscillators")
	soundscaper_patch_tracktion_source("${source}" "${destination}" "${oscillators}.h"
		"6d92d9bf09873cd52d28da28a7c8592ba1ff1c2558b768a7fcc1a5a4ff5ab79d"
		"    MultiVoiceOscillator (int maxVoices = 8);\n\n    void start();"
		"    MultiVoiceOscillator (int maxVoices = 8);\n\n    void start (bool resetPhase = false);")
	soundscaper_read_tracktion_source("${source}" "${oscillators}.cpp"
		"0020bb36b06b7c873667d85891eab2aa60c89f5a5f3b21b3df630077ac626ab4"
		oscillatorCode)
	string(REPLACE
		[=[void MultiVoiceOscillator::start()
{
    for (int i = 0; i < oscillators.size(); i += 2)
    {
        const float phase = random.nextFloat();]=]
		[=[void MultiVoiceOscillator::start (bool resetPhase)
{
    for (int i = 0; i < oscillators.size(); i += 2)
    {
        const float phase = resetPhase ? 0.0f : random.nextFloat();]=] oscillatorPhase "${oscillatorCode}")
	if(oscillatorPhase STREQUAL oscillatorCode)
		message(FATAL_ERROR "The Tracktion oscillator phase patch no longer matches")
	endif()
	soundscaper_prepare_tracktion_oscillator_tables("${destination}/${oscillators}.cpp" "${oscillatorPhase}")
	string(REPLACE [=[    FourOscVoice (FourOscPlugin& s) : synth (s)]=]
		[=[    FourOscVoice (FourOscPlugin& s)
        : synth (s), resetOscillatorPhase (bool (s.state.getProperty ("soundscaperResetOscillatorPhase", false)))]=] voice "${input}")
	string(REPLACE "    FourOscPlugin& synth;" "    FourOscPlugin& synth;\n    const bool resetOscillatorPhase;" state "${voice}")
	string(REPLACE "            for (auto& o : oscillators)\n                o.start();"
		"            for (auto& o : oscillators)\n                o.start (resetOscillatorPhase);" patched "${state}")
	if(voice STREQUAL input OR state STREQUAL voice OR patched STREQUAL state)
		message(FATAL_ERROR "The Tracktion MIDI oscillator phase patches no longer match")
	endif()
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()

function(soundscaper_prepare_tracktion_oscillator_tables destination sourceCode)
	string(FIND "${sourceCode}" "static float triangle (" formulasStart)
	string(FIND "${sourceCode}" "void Oscillator::start()" formulasEnd)
	string(FIND "${sourceCode}" "    auto start = juce::Time::getCurrentTime();" constructorStart)
	string(FIND "${sourceCode}" "    tableCache.add (this);" constructorEnd)
	if(formulasStart LESS 0 OR formulasEnd LESS formulasStart OR constructorStart LESS formulasEnd OR constructorEnd LESS constructorStart)
		message(FATAL_ERROR "The Tracktion oscillator table patch no longer matches")
	endif()
	string(SUBSTRING "${sourceCode}" 0 ${formulasStart} head)
	math(EXPR bodyLength "${constructorStart} - ${formulasEnd}")
	string(SUBSTRING "${sourceCode}" ${formulasEnd} ${bodyLength} body)
	string(SUBSTRING "${sourceCode}" ${constructorEnd} -1 tail)
	set(tableBuilder "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-oscillator-tables.inc")
	set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${tableBuilder}")
	file(READ "${tableBuilder}" tableCode)
	file(CONFIGURE OUTPUT "${destination}" CONTENT "${head}${body}${tableCode}\n${tail}" @ONLY)
endfunction()

function(soundscaper_patch_tracktion_midi_pitch source destination input output)
	set(header "modules/tracktion_engine/plugins/effects/tracktion_FourOscPlugin.h")
	soundscaper_patch_tracktion_source("${source}" "${destination}" "${header}"
		"6c28b034272b2b85630c4e22c689b7d6bcd4c526da4358440f4789763bcdb2ed"
		"    float getCurrentTempo()                             { return currentTempo; }\n\nprivate:"
		[=[    float getCurrentTempo()                             { return currentTempo; }

    double getSoundscaperPitchBend (const juce::MPENote& note) const noexcept
    {
        return soundscaperTranspose + (soundscaperBend.empty() ? note.totalPitchbendInSemitones : soundscaperSemitones);
    }

    double getSoundscaperPitchLimit() const noexcept { return soundscaperPitchLimit; }

private:
    std::vector<SoundscaperFaderPoint> soundscaperBend;
    double soundscaperPitchOrigin = 0.0;
    double soundscaperPitchLimit = std::numeric_limits<double>::infinity();
    double soundscaperTranspose = 0.0;
    float soundscaperSemitones = 0.0f;]=])
	string(REPLACE [=[
            double note = activeNoteSmoothed + currentlyPlayingNote.totalPitchbendInSemitones;
]=] [=[
            double note = activeNoteSmoothed + synth.getSoundscaperPitchBend (currentlyPlayingNote);
]=] voice "${input}")
	string(REPLACE [=[
            o.setNote (float (note));
            o.setGain (juce::Decibels::decibelsToGain (paramValue (synth.oscParams[idx]->level)));
]=] [=[
            const auto pitchLimit = synth.getSoundscaperPitchLimit();
            o.setNote (float (std::min (note, pitchLimit)));
            o.setGain (note < pitchLimit ? juce::Decibels::decibelsToGain (paramValue (synth.oscParams[idx]->level)) : 0.0f);
]=] limited "${voice}")
	string(REPLACE [=[
    reverb.setSampleRate (info.sampleRate);
]=] [=[
    const auto pitch = state.getChildWithName ("SOUNDSCAPERMIDIBEND");
    soundscaperBend = readSoundscaperFaderCurve (pitch, -129.0, 129.0, std::nullopt);
    soundscaperTranspose = 0.0;
    soundscaperPitchLimit = std::numeric_limits<double>::infinity();
    if (auto* clip = getOwnerClip())
    {
        const auto transpose = static_cast<double> (state.getProperty ("soundscaperTranspose", 0.0));
        if (std::isfinite (transpose) && std::abs (transpose) <= 1024.0)
            soundscaperTranspose = transpose;

        const auto offset = static_cast<double> (pitch.getProperty ("sourceOffset", -1.0));
        if (std::isfinite (offset) && offset >= 0.0)
        {
            const auto pos = clip->getPosition();
            soundscaperPitchOrigin = (pos.getStart() - pos.offset).inSeconds() + offset;
        }
        else
            soundscaperBend.clear();

        if (soundscaperTranspose != 0.0 || ! soundscaperBend.empty())
            soundscaperPitchLimit = 69.0 + 12.0 * std::log2 (info.sampleRate / 880.0);
    }
    else
        soundscaperBend.clear();

    reverb.setSampleRate (info.sampleRate);
]=] initialised "${limited}")
	string(REPLACE [=[
        while (todo > 0)
        {
            int thisBlock = std::min (32, todo);
]=] [=[
        // Re-evaluate from Edit time so seeks, loops and cropped renders use the same bend.
        const auto period = 1.0 / getSampleRate();
        const auto pitchStart = fc.editTime.getStart().inSeconds() - soundscaperPitchOrigin;
        int pitchFrames = 0;
        while (todo > 0)
        {
            int thisBlock = std::min (32, todo);
            if (! soundscaperBend.empty())
            {
                if (pitchFrames == 0)
                    pitchFrames = static_cast<int> (soundscaper_tracktion_pitch_span (soundscaperBend.data(), soundscaperBend.size(),
                        pitchStart + (pos - fc.bufferStartSample) * period, period, size_t (todo), &soundscaperSemitones));
                thisBlock = std::min (thisBlock, pitchFrames);
                pitchFrames -= thisBlock;
            }
]=] patched "${initialised}")
	if(voice STREQUAL input OR limited STREQUAL voice OR initialised STREQUAL limited OR patched STREQUAL initialised)
		message(FATAL_ERROR "The Tracktion MIDI pitch patches no longer match")
	endif()
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()

function(soundscaper_prepare_tracktion_midi_handoffs source destination)
	set(list "modules/tracktion_engine/midi/tracktion_MidiList.cpp")
	soundscaper_read_tracktion_source("${source}" "${list}"
		"161898bf64101cb385b7ef5a99d18bedd8ad5909fa0d422a4ae734ec70fe1a79" original)
	string(REPLACE [=[
    auto time = edge == startEdge ? getEditStartTime (clip)
                                  : std::min (getEditEndTime (clip), pos.getEnd()) - TimeDuration::fromSeconds (0.0001);
]=] [=[
    const auto early = getNoteOffVelocity() == 127 && bool (clip.state.getProperty ("soundscaperMidiSwitches", false))
                        ? TimeDuration() : TimeDuration::fromSeconds (0.0001);
    auto time = edge == startEdge ? getEditStartTime (clip)
                                  : std::min (getEditEndTime (clip), pos.getEnd()) - early;
]=] code "${original}")
	string(REPLACE [=[
    auto time = edge == startEdge ? clip.getQuantisation().roundBeatToNearest (startBeat + toDuration (clip.getContentStartBeat()))
                                  : std::min (clip.getQuantisation().roundBeatToNearest (startBeat + toDuration (clip.getContentStartBeat()))
                                              + lengthInBeats, clip.edit.tempoSequence.toBeats (pos.getEnd())) - 0.00001_bd;
]=] [=[
    const auto early = getNoteOffVelocity() == 127 && bool (clip.state.getProperty ("soundscaperMidiSwitches", false))
                        ? BeatDuration() : 0.00001_bd;
    auto time = edge == startEdge ? clip.getQuantisation().roundBeatToNearest (startBeat + toDuration (clip.getContentStartBeat()))
                                  : std::min (clip.getQuantisation().roundBeatToNearest (startBeat + toDuration (clip.getContentStartBeat()))
                                              + lengthInBeats, clip.edit.tempoSequence.toBeats (pos.getEnd())) - early;
]=] patched "${code}")
	if(code STREQUAL original OR patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion MIDI handoff timing patches no longer match")
	endif()
	file(CONFIGURE OUTPUT "${destination}/${list}" CONTENT "${patched}" @ONLY)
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
