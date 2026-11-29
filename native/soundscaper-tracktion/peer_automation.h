// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_reply.h"
#include "peer_request.h"

namespace soundscaper::tracktion_backend::peer_automation
{
using peer_request::mixerValue;
using peer_request::requireFields;
using peer_request::text;

inline TrackParameter trackParameter(const juce::DynamicObject& request)
{
	const auto parameter = text(request, "parameter", 6);
	if (parameter == "gainDb") return TrackParameter::gainDb;
	if (parameter == "pan") return TrackParameter::pan;
	throw std::invalid_argument("The Tracktion automation parameter is unsupported");
}

inline juce::var dispatchPreview(Session& session, const juce::DynamicObject& request, const juce::String& kind)
{
	if (kind == "setFilterPreview")
	{
		requireFields(request, {"filterId", "control", "value"});
		const auto filter = text(request, "filterId", 64);
		if (filter.length() != 64 || !filter.containsOnly("0123456789abcdef"))
			throw std::invalid_argument("The Soundscaper filter identity is invalid");
		const auto control = text(request, "control", 9);
		if (control != "frequency" && control != "q") throw std::invalid_argument("The Soundscaper filter control is invalid");
		const auto quality = control == "q";
		const auto preview = request.getProperty("value").isVoid() ? std::nullopt
			: std::optional{mixerValue(request, "value", quality ? 0.1f : 10.0f, quality ? 30.0f : 24000.0f)};
		session.setFilterPreview(filter, quality, preview);
	}
	else if (kind == "setRoutingPreview")
	{
		requireFields(request, {"edgeId", "value"});
		const auto edge = text(request, "edgeId", 64);
		if (edge.length() != 64 || !edge.containsOnly("0123456789abcdef"))
			throw std::invalid_argument("The Soundscaper routing identity is invalid");
		const auto preview = request.getProperty("value").isVoid() ? std::nullopt
			: std::optional{mixerValue(request, "value", 0.0f, 4.0f)};
		session.setRoutingPreview(edge, preview);
	}
	else
	{
		requireFields(request, {"stripId", "stripKind", "parameter", "value"});
		const auto strip = text(request, "stripKind", 10);
		const auto parameter = trackParameter(request);
		const auto gain = parameter == TrackParameter::gainDb;
		const auto preview = request.getProperty("value").isVoid() ? std::nullopt
			: std::optional{mixerValue(request, "value", gain ? 0.0f : -1.0f, gain ? 4.0f : 1.0f)};
		if (strip == "master" && request.getProperty("stripId").isVoid())
			session.setMasterAutomationPreview(parameter, preview);
		else if (strip == "track" || strip == "mixer-node")
			session.setAutomationPreview(text(request, "stripId", 512), strip == "mixer-node", parameter, preview);
		else
			throw std::invalid_argument("The Soundscaper mixer strip is invalid");
	}
	return peer_reply::transportView(session);
}
}
