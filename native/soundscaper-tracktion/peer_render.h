// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_request.h"

#include <cmath>
#include <optional>

namespace soundscaper::tracktion_backend::peer_render
{
struct RenderRange
{
	Frame start, end;
	Session::RenderFormat format;
	std::optional<Session::RenderClipInput> clipInput;
	std::optional<double> playbackRate;
};

inline RenderRange read(const juce::DynamicObject& request, const juce::String& kind, const Session& session)
{
	using peer_request::boundedInteger;
	using peer_request::requireFields;
	const auto floatPcm = kind != "render";
	const auto ranged = floatPcm || request.hasProperty("start") || request.hasProperty("end");
	std::optional<Session::RenderClipInput> clipInput;
	std::optional<double> playbackRate;
	if (kind == "renderPcm" && request.hasProperty("playbackRate"))
	{
		requireFields(request, {"revision", "start", "end", "asset", "playbackRate"});
		const auto& value = request.getProperty("playbackRate");
		const auto rate = static_cast<double>(value);
		if ((!value.isDouble() && !value.isInt() && !value.isInt64()) || !(rate >= 0.5 && rate <= 2.0))
			throw std::invalid_argument("The Tracktion render playback rate is invalid");
		playbackRate = rate;
	}
	else if (floatPcm && request.hasProperty("clipInput"))
	{
		if (kind == "renderPcmStream") requireFields(request, {"revision", "start", "end", "clipInput"});
		else requireFields(request, {"revision", "start", "end", "asset", "clipInput"});
		const auto* input = request.getProperty("clipInput").getDynamicObject();
		if (!input || input->getProperties().size() != 2 || !input->getProperty("isolateStart").isBool())
			throw std::invalid_argument("The Tracktion render clip range is invalid");
		clipInput = Session::RenderClipInput{boundedInteger(*input, "end"), static_cast<bool>(input->getProperty("isolateStart"))};
	}
	else if (kind == "renderPcmStream") requireFields(request, {"revision", "start", "end"});
	else if (ranged) requireFields(request, {"revision", "start", "end", "asset"});
	else requireFields(request, {"revision", "asset"});
	const auto start = ranged ? boundedInteger(request, "start") : Frame{};
	const auto end = ranged ? boundedInteger(request, "end") : session.mixEnd();
	const auto frames = end - start;
	const auto maximumFrames = (64 * 1024 * 1024) / (session.renderChannels() * static_cast<int>(sizeof(float)));
	if (kind == "renderPcm" && (frames > maximumFrames || (playbackRate && std::llround(frames / *playbackRate) > maximumFrames)))
		throw std::invalid_argument("The Tracktion float PCM range exceeds 64 MiB");
	return {start, end, floatPcm ? Session::RenderFormat::float32 : Session::RenderFormat::wav16, clipInput, playbackRate};
}
}
