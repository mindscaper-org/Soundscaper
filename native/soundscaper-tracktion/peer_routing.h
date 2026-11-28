// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_reply.h"
#include "peer_request.h"

namespace soundscaper::tracktion_backend::peer_routing
{
using peer_reply::record;
using peer_request::itemId;
using peer_request::mixerValue;
using peer_request::requireFields;
using peer_request::text;

inline juce::var routingReply(const TrackRouting& routing)
{
	juce::var compressor;
	if (routing.compressor)
	{
		const auto& settings = *routing.compressor;
		const auto key = settings.detector ? juce::var(juce::String(std::to_string(*settings.detector))) : juce::var();
		compressor = record({{"detectorTrackId", key}, {"thresholdDb", settings.thresholdDb}, {"slope", settings.slope},
		                     {"attackMs", settings.attackMs}, {"releaseMs", settings.releaseMs}, {"enabled", settings.enabled}});
	}
	return record({{"mix", peer_reply::trackMixReply(routing.mix)}, {"output", juce::String(routing.output)},
	               {"compressor", compressor}, {"compressorEditable", routing.compressorEditable}});
}

inline std::optional<TrackCompressor> readCompressor(const juce::var& value)
{
	if (value.isVoid()) return std::nullopt;
	const auto* settings = value.getDynamicObject();
	if (!settings || settings->getProperties().size() != 6 || !settings->hasProperty("detectorTrackId")
	    || !settings->getProperty("enabled").isBool())
		throw std::invalid_argument("The Tracktion compressor settings are invalid");
	return TrackCompressor{
		settings->getProperty("detectorTrackId").isVoid() ? std::nullopt : std::optional{itemId(*settings, "detectorTrackId")},
		mixerValue(*settings, "thresholdDb", -40.0, 0.0), mixerValue(*settings, "slope", 0.0, 0.95),
		mixerValue(*settings, "attackMs", 0.3, 200.0), mixerValue(*settings, "releaseMs", 10.0, 300.0),
		static_cast<bool>(settings->getProperty("enabled")),
	};
}

inline juce::var dispatch(Session& session, const juce::DynamicObject& request, const juce::String& kind, Revision revision)
{
	if (kind == "trackRouting")
	{
		requireFields(request, {"revision", "trackId"});
		return routingReply(session.trackRouting(revision, itemId(request, "trackId")));
	}
	if (kind == "setTrackOutput")
	{
		requireFields(request, {"revision", "trackId", "output"});
		const auto output = text(request, "output", 20);
		const auto target = output == "main" || output == "none" ? std::nullopt : std::optional{itemId(request, "output")};
		session.setTrackOutput(revision, itemId(request, "trackId"), target, output == "none");
	}
	else
	{
		requireFields(request, {"revision", "trackId", "compressor"});
		session.setTrackCompressor(revision, itemId(request, "trackId"), readCompressor(request.getProperty("compressor")));
	}

	return record({{"revision", peer_reply::number(session.revision())}, {"itemId", juce::var()},
	               {"history", peer_reply::editHistoryReply(session)}});
}
}
