# SPDX-License-Identifier: AGPL-3.0-only

function(soundscaper_prepare_tracktion_routing_gain source destination)
	set(graph "modules/tracktion_graph/tracktion_graph/tracktion_TestNodes.h")
	soundscaper_read_tracktion_source("${source}" "${graph}"
		"8b5bd54999a62e26733c0472cff99c3d9553397d944e904daac4478db7557f2d" code)
	string(REPLACE [=[
class GainNode final : public Node
{
public:
]=] [=[
class GainNode final : public Node
{
public:
    struct SoundscaperBlockGain
    {
        std::function<void (choc::buffer::ChannelArrayView<float>, juce::Range<int64_t>, float, int)> process;
        int minimumChannels = 0;
        std::vector<int> sourceForChannel;
        std::function<std::unique_ptr<Node> (std::unique_ptr<Node>)> remapOutput;

        explicit operator bool() const noexcept { return bool (process) || ! sourceForChannel.empty() || bool (remapOutput); }
    };

    void setSoundscaperBlockGain (SoundscaperBlockGain gain) { soundscaperBlockGain = std::move (gain); }

    static std::unique_ptr<Node> withSoundscaperBlockGain (std::unique_ptr<GainNode> node, SoundscaperBlockGain gain)
    {
        auto remapOutput = std::move (gain.remapOutput);
        node->setSoundscaperBlockGain (std::move (gain));
        if (remapOutput)
            return remapOutput (std::move (node));
        return node;
    }

    void prepareToPlay (const PlaybackInitialisationInfo&) override
    {
        if (soundscaperBlockGain)
            soundscaperLatency = getNodeProperties().latencyNumSamples;
    }

]=] code "${code}")
	string(REPLACE [=[
        if (nodeHash != 0)
            hash_combine (props.nodeID, nodeHash);
]=] [=[
        props.numberOfChannels = soundscaperBlockGain.sourceForChannel.empty()
            ? std::max (props.numberOfChannels, soundscaperBlockGain.minimumChannels)
            : static_cast<int> (soundscaperBlockGain.sourceForChannel.size());
        if (nodeHash != 0)
            hash_combine (props.nodeID, nodeHash);
]=] code "${code}")
	set(beforeGainProcess "${code}")
	string(REPLACE [=[
        jassert (pc.buffers.audio.getNumChannels() == input->getProcessedOutput().audio.getNumChannels());

        // Just pass out input on to our output
        copy (pc.buffers.audio, input->getProcessedOutput().audio);
        pc.buffers.midi.mergeFrom (input->getProcessedOutput().midi);

        float gain = gainFunction();

        if (gain == lastGain)
]=] [=[
        const auto source = input->getProcessedOutput();
        const auto channels = source.audio.getNumChannels();
        const auto destinations = pc.buffers.audio.getNumChannels();
        const auto& map = soundscaperBlockGain.sourceForChannel;
        if (! map.empty())
        {
            for (choc::buffer::ChannelCount channel = 0; channel < destinations; ++channel)
            {
                auto output = pc.buffers.audio.getChannel (channel);
                const auto inputChannel = map[channel];
                if (inputChannel >= 0 && static_cast<choc::buffer::ChannelCount> (inputChannel) < channels)
                    copy (output, source.audio.getChannel (static_cast<choc::buffer::ChannelCount> (inputChannel)));
                else
                    output.clear();
            }
        }
        else
        {
            if (destinations != channels)
                pc.buffers.audio.clear();
            if (channels > 0)
                copy (pc.buffers.audio.getFirstChannels (channels), source.audio);
        }
        pc.buffers.midi.mergeFrom (source.midi);

        float gain = gainFunction();

        if (soundscaperBlockGain.process)
        {
            soundscaperBlockGain.process (pc.buffers.audio, pc.referenceSampleRange, gain, soundscaperLatency);
            return;
        }

        if (gain == lastGain)
]=] code "${code}")
	if(code STREQUAL beforeGainProcess)
		message(FATAL_ERROR "The Tracktion routing gain process patch no longer matches")
	endif()
	string(REPLACE "    float lastGain = 0.0f;\n    size_t nodeHash = 0;"
		"    SoundscaperBlockGain soundscaperBlockGain;\n    int soundscaperLatency = 0;\n    float lastGain = 0.0f;\n    size_t nodeHash = 0;" code "${code}")
	string(REPLACE [=[
    std::function<float()> getGainFunction()
]=] [=[
    void setSoundscaperBlockGain (GainNode::SoundscaperBlockGain gain) { soundscaperBlockGain = std::move (gain); }
    const GainNode::SoundscaperBlockGain& getSoundscaperBlockGain() const { return soundscaperBlockGain; }

    std::function<float()> getGainFunction()
]=] code "${code}")
	string(REPLACE "    const int busID;\n    std::function<float()> gainFunction;"
		"    const int busID;\n    GainNode::SoundscaperBlockGain soundscaperBlockGain;\n    std::function<float()> gainFunction;" code "${code}")
	string(REPLACE [=[
    ReturnNode (std::unique_ptr<Node> inputNode, int busIDToUse)
        : input (std::move (inputNode)), busID (busIDToUse)
]=] [=[
    ReturnNode (std::unique_ptr<Node> inputNode, int busIDToUse, int channelHint = 0)
        : input (std::move (inputNode)), busID (busIDToUse), soundscaperChannelHint (channelHint)
]=] code "${code}")
	string(REPLACE [=[
        constexpr size_t returnNodeMagicHash = size_t (0x72657475726e);
]=] [=[
        // Plug-ins reserve their channels before ReturnNode finds its sends.
        if (! hasInitialised)
            props.numberOfChannels = std::max (props.numberOfChannels, soundscaperChannelHint);

        constexpr size_t returnNodeMagicHash = size_t (0x72657475726e);
]=] code "${code}")
	string(REPLACE "    bool hasInitialised = false, canUseSourceBuffers = false;"
		"    int soundscaperChannelHint = 0;\n    bool hasInitialised = false, canUseSourceBuffers = false;" code "${code}")
	string(REPLACE [=[
                ownedNodes.push_back (makeNode<GainNode> (std::move (sends[(size_t) i]), std::move (gainFunction), returnNodeID));
]=] [=[
                auto node = std::make_unique<GainNode> (sends[(size_t) i], std::move (gainFunction), returnNodeID);
                ownedNodes.push_back (GainNode::withSoundscaperBlockGain (std::move (node), sends[(size_t) i]->getSoundscaperBlockGain()));
]=] code "${code}")
	file(CONFIGURE OUTPUT "${destination}/${graph}" CONTENT "${code}" @ONLY)

	set(directory "modules/tracktion_engine/playback/graph")
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-routing-gain.inc"
		"${destination}/${directory}/soundscaper_routing_gain.inc" COPYONLY)
	configure_file("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/tracktion-speaker-mixing.inc"
		"${destination}/${directory}/soundscaper_speaker_mixing.inc" COPYONLY)
endfunction()

function(soundscaper_patch_tracktion_route_preview code output)
	string(REPLACE [=[private:
    //==============================================================================
    const int instanceId;]=] [=[
    std::shared_ptr<std::atomic<float>> soundscaperRoutingPreview (const juce::String& edge)
    {
        const std::scoped_lock lock (soundscaperRoutingPreviewMutex);
        auto& preview = soundscaperRoutingPreviews[edge];
        if (! preview)
            preview = std::make_shared<std::atomic<float>> (-1.0f);
        return preview;
    }

    void setSoundscaperRoutingPreview (const juce::String& edge, float value)
    {
        const std::scoped_lock lock (soundscaperRoutingPreviewMutex);
        if (const auto preview = soundscaperRoutingPreviews.find (edge); preview != soundscaperRoutingPreviews.end())
            preview->second->store (value, std::memory_order_relaxed);
    }

private:
    //==============================================================================
    std::mutex soundscaperRoutingPreviewMutex;
    std::map<juce::String, std::shared_ptr<std::atomic<float>>> soundscaperRoutingPreviews;
    const int instanceId;]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion route preview patch no longer matches")
	endif()
	set(${output} "${patched}" PARENT_SCOPE)
endfunction()

function(soundscaper_patch_tracktion_routing_gain code output)
	string(REPLACE [=[
namespace tracktion::inline engine
{
]=] [=[
namespace tracktion::inline engine
{

#include "soundscaper_routing_gain.inc"
]=] code "${code}")
	string(REPLACE [=[
            if (sendPlugin->isEnabled())
                node = makeNode<AuxSendNode> (std::move (node), sendPlugin->busNumber,
                                              SampleRateAndBlockSize { params.sampleRate, params.blockSize },
                                              *sendPlugin,
                                              playHeadState, trackMuteState,
                                              list.getEdit().engine.getEngineBehaviour().shouldProcessAuxSendWhenTrackIsMuted (*sendPlugin));
]=] [=[
            if (sendPlugin->isEnabled())
            {
                auto& edit = list.getEdit();
                auto send = std::make_unique<AuxSendNode> (std::move (node), sendPlugin->busNumber,
                                                          SampleRateAndBlockSize { params.sampleRate, params.blockSize },
                                                          *sendPlugin, playHeadState, trackMuteState,
                                                          edit.engine.getEngineBehaviour().shouldProcessAuxSendWhenTrackIsMuted (*sendPlugin));
                send->setSoundscaperBlockGain (soundscaperRoutingGain (sendPlugin->state, edit, playHeadState,
                                                                      params.sampleRate, params.forRendering));
                node = std::move (send);
            }
]=] code "${code}")
	string(REPLACE [=[
std::unique_ptr<tracktion::graph::Node> createNodeForAudioTrack (AudioTrack& at, const CreateNodeParams& params)
]=] [=[
std::unique_ptr<Node> createSoundscaperOutputGain (std::unique_ptr<Node> node, const juce::ValueTree& state, Edit& edit,
                                                 const CreateNodeParams& params)
{
    if (const auto envelope = state.getChildWithName ("SOUNDSCAPEROUTPUT"); envelope.isValid())
    {
        auto gain = soundscaperRoutingGain (envelope, edit, params.processState.playHeadState, params.sampleRate, params.forRendering);
        if (gain)
        {
            auto processor = std::make_unique<GainNode> (std::move (node), [] { return 1.0f; });
            return GainNode::withSoundscaperBlockGain (std::move (processor), std::move (gain));
        }
    }

    return node;
}

std::unique_ptr<tracktion::graph::Node> createNodeForAudioTrack (AudioTrack& at, const CreateNodeParams& params)
]=] code "${code}")
	string(REPLACE [=[
                node = makeNode<ReturnNode> (std::move (node), returnPlugin->busNumber);
]=] [=[
                node = makeNode<ReturnNode> (std::move (node), returnPlugin->busNumber,
                    std::clamp (static_cast<int> (returnPlugin->state.getProperty ("soundscaperAuxInputChannels", 0)), 0, 32));
]=] code "${code}")
	string(REPLACE [=[
    return node;
}

//==============================================================================
std::unique_ptr<tracktion::graph::Node> createNodeForSubmixTrack]=] [=[
    return createSoundscaperOutputGain (std::move (node), at.state, at.edit, params);
}

//==============================================================================
std::unique_ptr<tracktion::graph::Node> createNodeForSubmixTrack]=] code "${code}")
	string(REPLACE [=[
    if (auto masterVolPlugin = edit.getMasterVolumePlugin())
        node = createNodeForPlugin (*masterVolPlugin, nullptr, std::move (node), params);

    return node;
]=] [=[
    if (auto masterVolPlugin = edit.getMasterVolumePlugin())
        node = createNodeForPlugin (*masterVolPlugin, nullptr, std::move (node), params);

    return createSoundscaperOutputGain (std::move (node), edit.state, edit, params);
]=] code "${code}")
	string(REPLACE [=[
            node = createNodeForPlugin (*p, trackMuteState, std::move (node), params);
]=] [=[
            const auto remapChannels = p->isEnabled() && ! p->isDisabled();
            if (remapChannels)
                node = soundscaperRemapRackChannels (std::move (node), p->state.getProperty ("soundscaperRackInput"));
            node = createNodeForPlugin (*p, trackMuteState, std::move (node), params);
            if (remapChannels)
                node = soundscaperRemapRackChannels (std::move (node), p->state.getProperty ("soundscaperRackOutput"));
]=] patched "${code}")
	if(patched STREQUAL code)
		message(FATAL_ERROR "The Tracktion rack channel mapping patch no longer matches")
	endif()
	string(REPLACE [=[
    // Wires always use two source channels for the plugin's track, regardless of the
    // track's actual channel count (see guessSidechainRouting() and the sidechain editor UI)
    constexpr int trackChannels = 2;
]=] [=[
    // Tracktion's own wires retain their stereo prefix. Editor dynamics
    // carry the programme width so the detector follows its last channel.
    const auto programmeWidth = plugin.state.getProperty ("soundscaperProgrammeChannels",
        plugin.state.getProperty ("soundscaperGateProgrammeChannels", 2));
    const int trackChannels = std::clamp (static_cast<int> (programmeWidth), 1, 32);
]=] with_sidechain "${patched}")
	if(with_sidechain STREQUAL patched)
		message(FATAL_ERROR "The Tracktion Gate sidechain wire patch no longer matches")
	endif()
	string(REPLACE [=[
    // Query the incoming channel count from the input node
]=] [=[
    if (plugin.isEnabled())
    {
        node = soundscaperMixSpeakers (std::move (node), plugin.state.getProperty ("soundscaperSpeakerMix"));
        const auto programme = static_cast<int> (plugin.state.getProperty ("soundscaperProgrammeChannels",
            plugin.state.getProperty ("soundscaperGateProgrammeChannels", 0)));
        if (programme > 0 && programme <= 32 && node->getNodeProperties().numberOfChannels != programme)
            node = makeNode<ChannelRemappingNode> (std::move (node), ChannelMap::identity (programme));
    }

    // Query the incoming channel count from the input node
]=] with_layout "${with_sidechain}")
	if(with_layout STREQUAL with_sidechain)
		message(FATAL_ERROR "The Tracktion plug-in input layout patch no longer matches")
	endif()
	set(${output} "${with_layout}" PARENT_SCOPE)
endfunction()
