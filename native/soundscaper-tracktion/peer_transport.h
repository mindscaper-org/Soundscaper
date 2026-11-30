// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "peer_reply.h"
#include "peer_request.h"

namespace soundscaper::tracktion_backend::peer_transport
{
inline std::optional<juce::var> dispatch(Session& session, const juce::DynamicObject& request, const juce::String& kind)
{
	using peer_reply::record;
	using peer_reply::transportView;
	using peer_request::mixerValue;
	using peer_request::requireFields;
	const auto integer = [&request](const char* field) { return peer_request::boundedInteger(request, field); };
	if (kind == "setPlaybackWorkers")
	{
		requireFields(request, {"workers"});
		const auto workers = integer("workers");
		if (workers < 0 || workers > 8) throw std::invalid_argument("The Tracktion worker count is out of range");
		return record({{"workerCount", session.setPlaybackWorkers(static_cast<int>(workers))}});
	}
	if (kind == "transportStatus" || kind == "prepareOutput" || kind == "play" || kind == "playSelection"
	    || kind == "stop" || kind == "seek" || kind == "setLoop" || kind == "setPlaybackMonitoring")
	{
		if (kind == "playSelection")
		{
			std::optional<PlaybackBand> band;
			if (request.hasProperty("frequency"))
			{
				requireFields(request, {"start", "end", "frequency"});
				band = peer_request::playbackBand(request);
			}
			else requireFields(request, {"start", "end"});
			const auto start = integer("start");
			const auto end = integer("end");
			if (end <= start) throw std::invalid_argument("The Tracktion playback selection is empty");
			if (session.playbackReady()) session.play(start, false, end, band);
		}
		else if (kind == "play" || kind == "seek")
		{
			const auto withoutLoop = kind == "play" && request.hasProperty("withoutLoop");
			if (withoutLoop)
			{
				requireFields(request, {"frame", "withoutLoop"});
				const auto& enabled = request.getProperty("withoutLoop");
				if (!enabled.isBool() || !static_cast<bool>(enabled))
					throw std::invalid_argument("Playing without the short loop requires explicit opt-in");
			}
			else requireFields(request, {"frame"});
			const auto frame = integer("frame");
			if (kind == "seek") session.seek(frame);
			else if (session.playbackReady()) session.play(frame, withoutLoop);
		}
		else if (kind == "setLoop")
		{
			requireFields(request, {"enabled", "start", "end"});
			const auto& enabled = request.getProperty("enabled");
			if (!enabled.isBool()) throw std::invalid_argument("The Tracktion loop toggle must be a boolean");
			const auto start = integer("start");
			const auto end = integer("end");
			if (end <= start) throw std::invalid_argument("The Tracktion loop range is empty");
			session.setLoop(static_cast<bool>(enabled), start, end);
		}
		else if (kind == "setPlaybackMonitoring")
		{
			requireFields(request, {"enabled", "gain", "rate"});
			const auto& enabled = request.getProperty("enabled");
			if (!enabled.isBool()) throw std::invalid_argument("The Tracktion metronome setting must be a boolean");
			const auto& rate = request.getProperty("rate");
			if (!(rate.isDouble() || rate.isInt() || rate.isInt64())) throw std::invalid_argument("The Tracktion listening rate must be a number");
			session.setPlaybackMonitoring(static_cast<bool>(enabled), mixerValue(request, "gain", 0, 1), static_cast<double>(rate));
		}
		else
		{
			requireFields(request, {});
			if (kind == "prepareOutput") session.prepareSystemOutput();
			if (kind == "stop")
			{
				session.stop();
#if ! JUCE_WASM
				session.releasePlaybackModels();
#endif
			}
		}
		return transportView(session);
	}
	return std::nullopt;
}
}
