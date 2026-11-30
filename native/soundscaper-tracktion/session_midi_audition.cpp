// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <cmath>
#include <stdexcept>

namespace soundscaper::tracktion_backend
{
namespace
{
using Properties = std::initializer_list<juce::NamedValueSet::NamedValue>;

juce::ValueTree node(const juce::Identifier& type, Properties properties,
	std::initializer_list<juce::ValueTree> children = {})
{
	return juce::ValueTree(type, properties, children);
}

juce::ValueTree curve(const char* tag, float value)
{
	return node(tag, {}, {node("POINT", {{"time", 0}, {"value", value}})});
}

juce::ValueTree auditionEdit(const Session::MidiAudition& note, double seconds)
{
	const auto sequence = node("SEQUENCE", {{"ver", 1}, {"channelNumber", 1}}, {
		node("NOTE", {{"p", note.pitch}, {"b", 0}, {"l", 2 * seconds}, {"v", 100}, {"c", 0}}),
	});
	auto oscillator = node("PLUGIN", {{"id", 6}, {"type", "4osc"}, {"enabled", true}, {"waveShape1", note.waveform},
		{"ampAttack", .002}, {"ampRelease", .012}, {"ampSustain", 100}, {"masterLevel", -12}, {"soundscaperResetOscillatorPhase", true}});
	if (note.bend != 0.0f)
	{
		auto bend = curve("SOUNDSCAPERMIDIBEND", note.bend);
		bend.setProperty("sourceOffset", 0, nullptr);
		oscillator.appendChild(bend, nullptr);
	}
	if (note.left != 1.0f || note.right != 1.0f)
		oscillator.appendChild(node("SOUNDSCAPERMIDIMIX", {{"sourceOffset", 0}},
			{curve("LEFT", note.left), curve("RIGHT", note.right)}), nullptr);
	// The inline MIDI clip uses the same graph as a timeline clip, including
	// the fade state that admits its clip-owned oscillator.
	const auto fades = node("SOUNDSCAPERMIDIFADES", {{"sourceOffset", 0}, {"duration", seconds}, {"inDuration", 0}, {"outDuration", 0}});
	const auto clip = node("MIDICLIP", {{"id", 5}, {"start", 0}, {"length", seconds}, {"offset", 0}, {"sync", 1}},
		{sequence, oscillator, fades});
	const auto volume = [](int id) {
		return node("PLUGIN", {{"type", "volume"}, {"id", id}, {"enabled", true},
			{"volume", te::decibelsToVolumeFaderPosition(0.0f)}, {"pan", 0}, {"soundscaperPanChannels", 2}});
	};
	const auto devices = node("OUTPUTDEVICES", {}, {node("DEVICE", {{"name", "(default audio output)"}})});
	const auto track = node("TRACK", {{"id", 4}}, {volume(2), devices, clip});
	const auto tempo = node("TEMPOSEQUENCE", {}, {node("TEMPO", {{"startBeat", 0}, {"bpm", 120}, {"curve", 1}}),
		node("TIMESIG", {{"startBeat", 0}, {"numerator", 4}, {"denominator", 4}})});
	return node("EDIT", {{"soundscaperProjectSampleRate", note.sampleRate}}, {tempo, node("MASTERVOLUME", {}, {volume(1)}), track});
}
}

void Session::renderMidiAudition(const MidiAudition& note, const juce::File& output)
{
	if (output.exists() || output.isSymbolicLink() || !output.hasFileExtension("wav"))
		throw std::invalid_argument("The Tracktion piano audition requires a new output file");
	const auto frames = std::llround(note.sampleRate * 0.35);
	const auto end = tracktion::TimePosition::fromSamples(frames, note.sampleRate);
	const auto edit = state->makeEdit(auditionEdit(note, end.inSeconds()), te::Edit::forRendering);
	if (!edit) throw std::runtime_error("Cannot prepare the Tracktion piano audition");

	juce::TemporaryFile staging(output);
	te::Renderer::Parameters params(*edit);
	params.destFile = staging.getFile();
	params.audioFormat = state->engine.getAudioFileFormatManager().getWavFormat();
	params.time = {tracktion::TimePosition{}, end};
	params.tracksToDo = te::toBitSet(te::getAllTracks(*edit));
	params.sampleRateForAudio = note.sampleRate;
	params.blockSizeForAudio = 1024;
	params.bitDepth = 32;
	params.canRenderInMono = false;
	params.channelConfig = te::ChannelConfiguration::canonical(2);
	params.checkNodesForAudio = false;
	params.useMasterPlugins = true;
	auto task = te::render_utils::createRenderTask(params, "Soundscaper piano audition", nullptr, nullptr);
	if (!task) throw std::runtime_error("Cannot prepare the Tracktion piano audition graph");
	while (task->runJob() != juce::ThreadPoolJob::jobHasFinished) {}
	if (task->errorMessage.isNotEmpty() || !staging.overwriteTargetFileWithTemporary())
		throw std::runtime_error("Cannot publish the Tracktion piano audition");
}
}
