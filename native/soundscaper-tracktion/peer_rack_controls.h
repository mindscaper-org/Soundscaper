// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_reply.h"
#include "peer_request.h"

namespace soundscaper::tracktion_backend
{
juce::var dispatchRackEffectSettings(Session&, const juce::DynamicObject&);
juce::var dispatchSavedCompressorPreview(Session&, const juce::DynamicObject&);
juce::var dispatchRackDynamicsAnalysis(Session&, const juce::DynamicObject&);
juce::var dispatchParametricEq(Session&, const juce::DynamicObject&, const juce::String& kind);

inline bool isRackControlCommand(const juce::String& kind)
{
	return kind == "setRackControl" || kind == "setRackEffectSettings" || kind == "setCompressorPreview" || kind == "setParametricEq"
		|| kind == "auditionParametricEqBand" || kind == "readParametricEqSpectrum" || kind == "readDynamicsAnalysis";
}

inline juce::var dispatchRackControl(Session& session, const juce::DynamicObject& request, const juce::String& kind)
{
	if (kind == "setRackEffectSettings") return dispatchRackEffectSettings(session, request);
	if (kind == "setCompressorPreview") return dispatchSavedCompressorPreview(session, request);
	if (kind == "readDynamicsAnalysis") return dispatchRackDynamicsAnalysis(session, request);
	if (kind != "setRackControl") return dispatchParametricEq(session, request, kind);
	peer_request::requireFields(request, {"pluginId", "control", "value"});
	const auto& value = request.getProperty("value");
	if (!value.isDouble() && !value.isInt() && !value.isInt64())
		throw std::invalid_argument("The Tracktion rack value must be numeric");
	session.setRackControl(peer_request::itemId(request, "pluginId"), peer_request::text(request, "control", 9), static_cast<double>(value));
	return peer_reply::transportView(session);
}
}
