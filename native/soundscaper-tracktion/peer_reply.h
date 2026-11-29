// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session.h"

#include <algorithm>
#include <initializer_list>
#include <memory>
#include <utility>
#include <juce_core/juce_core.h>

namespace soundscaper::tracktion_backend::peer_reply
{
inline juce::var record(std::initializer_list<std::pair<const char*, juce::var>> fields)
{
	auto result = std::make_unique<juce::DynamicObject>();
	for (const auto& [key, value] : fields)
		result->setProperty(key, value);
	return juce::var(result.release());
}

inline juce::var number(std::int64_t value)
{
	return juce::var(static_cast<juce::int64>(value));
}

inline juce::var pageCursor(std::size_t end, std::size_t total)
{
	return end < total ? number(static_cast<std::int64_t>(end)) : juce::var();
}

inline juce::var editHistoryReply(const Session& session)
{
	const auto history = session.editHistory();
	return record({{"canUndo", history.canUndo}, {"canRedo", history.canRedo}});
}

inline juce::var trackMixReply(const TrackMix& mix)
{
	return record({{"gainDb", mix.gainDb}, {"pan", mix.pan}, {"muted", mix.muted}, {"solo", mix.solo}});
}

inline juce::var applyHistoryEdit(Session& session, Revision revision, bool redo)
{
	const auto keepsTimeline = session.historyKeepsTimeline(redo);
	const auto changed = redo ? session.redo(revision) : session.undo(revision);
	auto reply = record({{"revision", number(session.revision())}, {"itemId", juce::var()}});
	if (changed && keepsTimeline)
	{
		reply.getDynamicObject()->setProperty("timelineUnchanged", true);
		reply.getDynamicObject()->setProperty("history", editHistoryReply(session));
	}
	return reply;
}

inline juce::var saveProject(Session& session, Revision revision)
{
#if JUCE_WASM
	std::vector<std::string> referencedMedia;
	session.save(revision, &referencedMedia);
	juce::Array<juce::var> names;
	names.ensureStorageAllocated(static_cast<int>(referencedMedia.size()));
	for (const auto& name : referencedMedia) names.add(juce::String(name));
	return record({{"revision", number(session.revision())}, {"itemId", juce::var()}, {"mediaNames", juce::var(names)}});
#else
	session.save(revision);
	return record({{"revision", number(session.revision())}, {"itemId", juce::var()}});
#endif
}

inline juce::var transportObservation(Session& session)
{
	auto view = record({
		{"playing", session.isPlaying()}, {"recording", session.isRecording()},
		{"frame", number(std::max(Frame{}, session.playbackPosition()))},
	});
	if (session.outputInterrupted()) view.getDynamicObject()->setProperty("outputInterrupted", true);
	if (session.hasLoopOrPunchRecording()) view.getDynamicObject()->setProperty("loopOrPunchRecording", true);
	if (session.hasShortPlaybackLoop()) view.getDynamicObject()->setProperty("shortPlaybackLoop", true);
	if (const auto take = session.interruptedTake())
		view.getDynamicObject()->setProperty("interruptedTake", record({
			{"revision", number(take->revision)},
			{"itemId", take->item ? juce::var(juce::String(std::to_string(*take->item))) : juce::var{}},
		}));
	return view;
}

inline juce::var transportView(Session& session)
{
	const auto ready = session.playbackReady();
	auto view = transportObservation(session);
	view.getDynamicObject()->setProperty("ready", ready);
	if (const auto frames = session.playbackLatencyFrames(); frames > 0)
		view.getDynamicObject()->setProperty("latencyFrames", frames);
	return view;
}

inline juce::var clipReply(const ClipView& clip)
{
	return record({
		{"id", juce::String(std::to_string(clip.id))}, {"name", juce::String(clip.name).substring(0, 128)},
		{"start", number(clip.start)}, {"end", number(clip.end)}, {"sourceOffset", number(clip.sourceOffset)},
	});
}

inline constexpr auto clipPageRowLimit = 256u;

inline juce::var clipPageReply(const ClipPage& page, Revision revision, std::size_t offset)
{
	// Include JSON escaping and separators, leaving room for the 64 KiB frame's envelope.
	constexpr std::size_t rowBudget = 60 * 1024;
	// Four decimal 64-bit fields take up to 20 bytes each. A byte of the
	// untruncated UTF-8 name takes at most six bytes after JSON escaping.
	constexpr std::size_t fixedRowBytes = sizeof(R"({"id": "", "name": "", "start": , "end": , "sourceOffset": })") - 1 + 4 * 20 + 2;
	auto remaining = rowBudget;
	bool measureRows = false;
	for (const auto& clip : page.clips)
	{
		if (remaining < fixedRowBytes || clip.name.size() > (remaining - fixedRowBytes) / 6)
		{
			measureRows = true;
			break;
		}
		remaining -= fixedRowBytes + clip.name.size() * 6;
	}
	std::size_t bytes = 0;
	juce::MemoryOutputStream encoded;
	juce::Array<juce::var> clips;
	clips.ensureStorageAllocated(static_cast<int>(page.clips.size()));
	for (const auto& clip : page.clips)
	{
		auto row = clipReply(clip);
		if (measureRows)
		{
			encoded.reset();
			juce::JSON::writeToStream(encoded, row, true);
			bytes += encoded.getDataSize() + 2;
			if (bytes > rowBudget) break;
		}
		clips.add(std::move(row));
	}
	const auto next = pageCursor(offset + static_cast<std::size_t>(clips.size()), page.total);
	return record({{"revision", number(revision)}, {"clips", juce::var(clips)}, {"nextOffset", next}});
}

inline juce::var indexedClipReply(const IndexedClip& clip)
{
	return record({{"clip", clipReply(clip.clip)}, {"index", number(static_cast<std::int64_t>(clip.index))}});
}

inline juce::var indexedClipsReply(const std::vector<IndexedClip>& clips)
{
	juce::Array<juce::var> result;
	for (const auto& clip : clips) result.add(indexedClipReply(clip));
	return juce::var(result);
}

inline juce::var clipIdsReply(const std::vector<ClipId>& ids)
{
	juce::Array<juce::var> result;
	for (const auto id : ids) result.add(juce::String(std::to_string(id)));
	return juce::var(result);
}
}
