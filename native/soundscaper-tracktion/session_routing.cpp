// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <algorithm>
#include <cmath>
#include <unordered_map>
#include <unordered_set>

namespace soundscaper::tracktion_backend
{
namespace
{
// Follow consumer-to-source edges before adding a route. Aux buses pass their
// input to every return, including returns on tracks with no local clips.
void requireAcyclicRoute(te::AudioTrack& source, te::AudioTrack& receiver)
{
	std::unordered_map<te::Track*, std::vector<te::Track*>> inputs;
	std::unordered_map<int, std::vector<te::Track*>> sends;
	std::unordered_map<te::Track*, std::vector<int>> returns;
	for (auto* track : te::getAllTracks(source.edit))
	{
		for (auto* parent = track->getParentFolderTrack(); parent; parent = parent->getParentFolderTrack())
			if (parent->isSubmixFolder())
			{
				inputs[parent].push_back(track);
				break;
			}
		const auto* audio = dynamic_cast<te::AudioTrack*>(track);
		const auto* folder = dynamic_cast<te::FolderTrack*>(track);
		if (auto* output = audio ? &audio->getOutput() : folder ? folder->getOutput() : nullptr)
			if (auto* destination = output->getDestinationTrack()) inputs[destination].push_back(track);
		for (auto* plugin : track->getAllPlugins())
		{
			if (const auto detector = plugin->getSidechainSourceID(); detector.isValid())
				if (auto* key = te::findTrackForID(source.edit, detector)) inputs[track].push_back(key);
			if (auto* send = dynamic_cast<te::AuxSendPlugin*>(plugin)) sends[send->getBusNumber()].push_back(track);
			if (auto* receive = dynamic_cast<te::AuxReturnPlugin*>(plugin)) returns[track].push_back(receive->busNumber.get());
		}
	}

	std::unordered_set<te::Track*> visited;
	std::unordered_set<int> visitedBuses;
	std::vector<te::Track*> pending{&source};
	while (!pending.empty())
	{
		auto* track = pending.back();
		pending.pop_back();
		if (track == &receiver) throw std::invalid_argument("The Tracktion routing would create a cycle");
		if (!visited.insert(track).second) continue;
		if (const auto at = inputs.find(track); at != inputs.end())
			pending.insert(pending.end(), at->second.begin(), at->second.end());
		if (const auto at = returns.find(track); at != returns.end())
			for (const auto bus : at->second)
				if (const auto senders = sends.find(bus); senders != sends.end() && visitedBuses.insert(bus).second)
					pending.insert(pending.end(), senders->second.begin(), senders->second.end());
	}
}

juce::Array<te::CompressorPlugin*> trackCompressors(te::AudioTrack& track)
{
	juce::Array<te::CompressorPlugin*> found;
	for (auto* plugin : track.pluginList.getPlugins())
		if (auto* compressor = dynamic_cast<te::CompressorPlugin*>(plugin)) found.add(compressor);
	return found;
}

TrackCompressor compressorSettings(te::CompressorPlugin& compressor)
{
	const auto key = compressor.getSidechainSourceID();
	return {
		compressor.useSidechainTrigger && findActiveAudioTrack(compressor.edit, key)
			? std::optional{key.getRawID()} : std::nullopt,
		juce::Decibels::gainToDecibels(compressor.thresholdGain.getCachedValue().get()),
		compressor.ratio.getCachedValue().get(), compressor.attackMs.getCachedValue().get(),
		compressor.releaseMs.getCachedValue().get(), compressor.isEnabled(),
	};
}

bool supportedCompressor(const TrackCompressor& settings)
{
	const auto within = [](float value, float low, float high) { return std::isfinite(value) && value >= low && value <= high; };
	return within(settings.thresholdDb, -40.0f, 0.0f) && within(settings.slope, 0.0f, 0.95f)
		&& within(settings.attackMs, 0.3f, 200.0f) && within(settings.releaseMs, 10.0f, 300.0f);
}

bool matches(const TrackCompressor& left, const TrackCompressor& right)
{
	return left.detector == right.detector && left.enabled == right.enabled
		&& std::abs(left.thresholdDb - right.thresholdDb) < 0.0001f
		&& left.slope == right.slope && left.attackMs == right.attackMs && left.releaseMs == right.releaseMs;
}
}

TrackRouting Session::trackRouting(Revision expected, TrackId id) const
{
	auto& s = *state;
	s.checkRevision(expected);
	auto& track = s.track(id);
	const auto& output = track.getOutput();
	const auto* destination = output.getDestinationTrack();
	const auto compressors = trackCompressors(track);
	const auto settings = compressors.size() == 1 ? std::optional{compressorSettings(*compressors[0])} : std::nullopt;
	const auto editable = compressors.size() <= 1 && (!settings || supportedCompressor(*settings));
	return {trackMix(expected, id), track.isPartOfSubmix() ? "submix" : destination ? std::to_string(destination->itemID.getRawID())
	                    : output.outputsToNone() ? "none" : output.usesDefaultAudioOut() ? "main" : "device",
	        editable ? settings : std::nullopt, editable};
}

void Session::setTrackOutput(Revision expected, TrackId id, std::optional<TrackId> target, bool silent)
{
	auto& s = *state;
	s.checkRevision(expected);
	auto& track = s.track(id);
	if (track.isPartOfSubmix()) throw std::invalid_argument("The track outputs through its Tracktion submix folder");
	auto& output = track.getOutput();
	auto* destination = target ? &s.track(*target) : nullptr;
	if (destination ? output.getDestinationTrack() == destination
	                : silent ? output.outputsToNone() : output.usesDefaultAudioOut()) return;
	if (destination) requireAcyclicRoute(track, *destination);
	s.begin("Change track output");
	if (destination) output.setOutputToTrack(destination);
	else if (silent) output.setOutputToNone();
	else output.setOutputToDefaultDevice(false);
	s.commit(true);
}

void Session::setTrackCompressor(Revision expected, TrackId id, const std::optional<TrackCompressor>& settings)
{
	auto& s = *state;
	s.checkRevision(expected);
	auto& track = s.track(id);
	const auto compressors = trackCompressors(track);
	if (compressors.size() > 1) throw std::invalid_argument("The track has multiple Tracktion compressors");
	auto* compressor = compressors.isEmpty() ? nullptr : compressors[0];
	if (!settings && !compressor) return;
	if (settings && !supportedCompressor(*settings)) throw std::invalid_argument("The Tracktion compressor value is out of range");
	const auto current = compressor ? std::optional{compressorSettings(*compressor)} : std::nullopt;
	if (current && !supportedCompressor(*current)) throw std::invalid_argument("The existing Tracktion compressor settings are out of range");
	if (settings && current && matches(*current, *settings)) return;
	const auto detector = settings ? settings->detector : std::nullopt;
	if (detector && (!current || current->detector != detector)) requireAcyclicRoute(s.track(*detector), track);

	s.begin(settings ? "Set track compressor" : "Remove track compressor");
	if (!settings)
	{
		compressor->removeFromParent();
	}
	else
	{
		if (!compressor)
		{
			auto plugin = s.edit->getPluginCache().createNewPlugin(te::CompressorPlugin::xmlTypeName, {});
			compressor = dynamic_cast<te::CompressorPlugin*>(plugin.get());
			if (!compressor) throw std::runtime_error("Cannot create the Tracktion compressor");
			const auto fader = track.pluginList.getPlugins().indexOf(track.getVolumePlugin());
			track.pluginList.insertPlugin(plugin, fader, nullptr);
		}
		compressor->thresholdGain.getCachedValue() = juce::Decibels::decibelsToGain(settings->thresholdDb);
		compressor->ratio.getCachedValue() = settings->slope;
		compressor->attackMs.getCachedValue() = settings->attackMs;
		compressor->releaseMs.getCachedValue() = settings->releaseMs;
		compressor->setSidechainSourceID(detector ? te::EditItemID::fromRawID(*detector) : te::EditItemID{});
		compressor->useSidechainTrigger = detector.has_value();
		if (detector && compressor->getNumWires() == 0) compressor->guessSidechainRouting();
		compressor->setEnabled(settings->enabled);
	}
	s.commit(true);
}
}
