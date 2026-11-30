// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"
#include "session_sample_rates.h"
#include "staged_file_output.h"

#include <algorithm>
#include <cstring>
#include <map>
#include <set>
#include <stdexcept>

#include "tracktion-split-stretch.inc"

namespace soundscaper::tracktion_backend
{
namespace
{
constexpr auto selectionName = "selection.xml";
constexpr auto metadataLimit = 16 * 1024 * 1024;
constexpr auto pasteReplyLimit = 32;

bool stageSelection(const juce::ValueTree& selection, const juce::File& file)
{
	const auto xml = selection.createXml();
	if (!xml) return false;
	StagedFileOutput output(file, metadataLimit);
	if (!output.ready()) return false;
	xml->writeTo(output, {});
	return output.complete();
}

struct ClipboardGeneration
{
	juce::File directory;
	bool published = false;
	~ClipboardGeneration() { if (!published) directory.deleteRecursively(); }
};

bool generationName(const juce::String& name)
{
	return name.length() == 32 && name.containsOnly("0123456789abcdef");
}

Frame frameField(const juce::ValueTree& state, const juce::Identifier& name)
{
	return static_cast<juce::int64>(state[name]);
}

juce::String mediaReference(const juce::File& file)
{
	return juce::String(mediaDirectory) + "/" + file.getFileName();
}

bool matchingWaveContent(const juce::File& existing, const juce::File& staged)
{
	auto remaining = existing.getSize();
	if (remaining <= 0 || remaining != staged.getSize() || !existing.existsAsFile() || !staged.existsAsFile())
		return false;

	juce::FileInputStream existingInput(existing), stagedInput(staged);
	if (!existingInput.openedOk() || !stagedInput.openedOk()) return false;

	constexpr juce::int64 maximumChunk = 256 * 1024;
	const auto chunk = std::min(remaining, maximumChunk);
	juce::HeapBlock<char> existingBytes(static_cast<std::size_t>(chunk)), stagedBytes(static_cast<std::size_t>(chunk));
	while (remaining > 0)
	{
		const auto bytes = static_cast<int>(std::min(remaining, chunk));
		if (existingInput.read(existingBytes, bytes) != bytes || stagedInput.read(stagedBytes, bytes) != bytes
		    || std::memcmp(existingBytes.getData(), stagedBytes.getData(), static_cast<std::size_t>(bytes)) != 0)
			return false;
		remaining -= bytes;
	}
	// Require both streams to finish at the compared size, even if a file changed after the size check.
	char trailing = 0;
	return existingInput.read(&trailing, 1) == 0 && stagedInput.read(&trailing, 1) == 0
	    && existingInput.getStatus().wasOk() && stagedInput.getStatus().wasOk();
}

struct PasteClip
{
	juce::ValueTree state;
	juce::File source;
	int lane;
	Frame first, last, sourceTrim;
};
}

std::vector<ClipId> Session::copyRange(Revision expected, RangeDeleteMode mode, std::optional<TrackId> trackId,
                                     Frame start, Frame end, const juce::File& clipboard, bool cut)
{
	auto& s = *state;
	s.checkRevision(expected);
	const auto allTracks = mode == RangeDeleteMode::allTracks;
	if (trackId.has_value() == allTracks || start >= end)
		throw std::invalid_argument("Choose a nonempty time range and its Tracktion track scope");
	static_cast<void>(s.position(start));
	static_cast<void>(s.position(end));
	const auto targets = allTracks ? te::getAudioTracks(*s.edit) : juce::Array<te::AudioTrack*>{ &s.track(*trackId) };
	const auto generation = juce::Uuid().toString();
	juce::ValueTree selection("SOUNDSCAPERCLIPBOARD");
	selection.setProperty("generation", generation, nullptr);
	selection.setProperty("rate", s.sampleRate, nullptr);
	selection.setProperty("frames", static_cast<juce::int64>(end - start), nullptr);
	std::map<juce::String, juce::String> references;
	std::set<juce::File> sources;
	for (auto* track : targets)
	{
		juce::ValueTree lane("LANE");
		lane.setProperty("name", track->getName(), nullptr);
		for (auto* clip : track->getClips())
		{
			const auto position = clip->getPosition();
			const auto origin = tracktion::toSamples(position.getStart(), s.sampleRate);
			const auto first = std::max(start, origin);
			const auto last = std::min(end, tracktion::toSamples(position.getEnd(), s.sampleRate));
			if (first >= last) continue;
			if (isInlineMidiClip(*clip)) throw std::invalid_argument("The Tracktion time-range clipboard does not support MIDI clips");
			const auto& sourceRef = clip->getSourceFileReference();
			const auto [reference, inserted] = references.try_emplace(sourceRef.source.get());
			if (inserted)
			{
				const auto file = sourceRef.getFile();
				reference->second = mediaReference(file);
				if (file == juce::File{} || ownedMediaFile(s.directory, reference->second) != file)
					throw std::invalid_argument("The Tracktion clipboard requires project-owned audio");
				sources.insert(file);
			}
			juce::ValueTree item("ITEM");
			item.setProperty("first", static_cast<juce::int64>(first - start), nullptr);
			item.setProperty("last", static_cast<juce::int64>(last - start), nullptr);
			item.setProperty("trim", static_cast<juce::int64>(first - origin), nullptr);
			auto clipState = te::ClipCopy::fromClip(*clip).getState();
			clipState.setProperty(te::IDs::source, reference->second, nullptr);
			item.addChild(clipState, -1, nullptr);
			lane.addChild(item, -1, nullptr);
		}
		selection.addChild(lane, -1, nullptr);
	}
	if (sources.empty()) throw std::invalid_argument("The selected time range contains no audio");
	if (clipboard.isSymbolicLink() || (clipboard.exists() && !clipboard.isDirectory()))
		throw std::invalid_argument("The Tracktion clipboard directory is invalid");
	ClipboardGeneration snapshot{clipboard.getChildFile(generation)};
	const auto media = snapshot.directory.getChildFile(mediaDirectory);
	if (!media.createDirectory().wasOk()) throw std::invalid_argument("Cannot create Tracktion clipboard storage");
	for (const auto& source : sources)
	{
		if (ownedMediaFile(s.directory, mediaReference(source)) != source)
			throw std::invalid_argument("The Tracktion clipboard requires project-owned audio");
		const auto stagedWave = media.getChildFile(source.getFileName());
		copyOwnedWave(source, stagedWave, "Cannot preserve Tracktion clipboard media");
		if (!hasReadableWaveFrames(stagedWave))
			throw std::invalid_argument("The Tracktion clipboard requires complete project audio");
	}
	const juce::TemporaryFile staged(clipboard.getChildFile(selectionName));
	if (!stageSelection(selection, staged.getFile()))
		throw std::invalid_argument("The Tracktion clipboard selection could not be staged");
	const auto publish = [&]
	{
		if (!staged.overwriteTargetFileWithTemporary())
			throw std::invalid_argument("Cannot publish the Tracktion clipboard");
		snapshot.published = true;
	};
	std::vector<ClipId> removedIds;
	if (cut) removedIds = s.deleteRange(mode, trackId, start, end, publish);
	else publish();
	for (const auto& old : clipboard.findChildFiles(juce::File::findDirectories, false))
		if (old != snapshot.directory && generationName(old.getFileName()) && !old.isSymbolicLink()) old.deleteRecursively();
	return removedIds;
}

std::vector<IndexedClip> Session::pasteRange(Revision expected, RangePasteMode mode, TrackId trackId, Frame start, const juce::File& clipboard)
{
	auto& s = *state;
	s.checkRevision(expected);
	const auto at = s.position(start);
	const auto file = clipboard.getChildFile(selectionName);
	if (clipboard.isSymbolicLink() || file.isSymbolicLink() || !file.existsAsFile() || file.getSize() > metadataLimit)
		throw std::invalid_argument("There is no Tracktion clipboard selection");
	const auto xml = juce::parseXML(file);
	if (!xml || !xml->hasTagName("SOUNDSCAPERCLIPBOARD")) throw std::invalid_argument("Invalid Tracktion clipboard selection");
	const auto selection = juce::ValueTree::fromXml(*xml);
	const auto generation = selection["generation"].toString();
	const int rate = selection["rate"];
	const auto duration = frameField(selection, "frames");
	if (!generationName(generation) || !isProjectSampleRate(rate) || duration <= 0
	    || duration > tracktion::toSamples(te::Edit::getMaximumEditEnd(), rate))
		throw std::invalid_argument("Invalid Tracktion clipboard timing");
	const auto mediaRoot = clipboard.getChildFile(generation);
	if (mediaRoot.isSymbolicLink()) throw std::invalid_argument("Invalid Tracktion clipboard media directory");
	const auto translate = [&](Frame frame)
	{
		return tracktion::toSamples(tracktion::TimeDuration::fromSamples(frame, rate), s.sampleRate);
	};
	const auto width = translate(duration);
	if (width <= 0) throw std::invalid_argument("The Tracktion clipboard is shorter than one destination sample");
	static_cast<void>(s.position(start + width));
	constexpr auto invalidClip = "Invalid Tracktion clipboard clip or source interval";
	const auto maximumSourceFrame = tracktion::toSamples(te::Edit::getMaximumEditEnd(), rate);
	std::map<juce::String, juce::File> sources;
	std::vector<PasteClip> clips;
	for (int lane = 0; lane < selection.getNumChildren(); ++lane)
		for (const auto& item : selection.getChild(lane))
		{
			const auto first = frameField(item, "first");
			const auto last = frameField(item, "last");
			const auto trim = frameField(item, "trim");
			auto clip = item.getChild(0);
			if (!clip.hasType(te::IDs::AUDIOCLIP) || first < 0 || last > duration || trim < 0
			    || trim > maximumSourceFrame || first >= last)
				throw std::invalid_argument(invalidClip);
			const auto translatedFirst = translate(first), translatedLast = translate(last);
			if (translatedFirst >= translatedLast) throw std::invalid_argument(invalidClip);
			const auto [source, inserted] = sources.try_emplace(clip.getProperty(te::IDs::source).toString());
			if (inserted)
			{
				source->second = ownedMediaFile(mediaRoot, source->first);
				if (source->second == juce::File{}) throw std::invalid_argument(invalidClip);
			}
			// The parsed tree belongs to this paste. Tracktion copies the state when remapping its IDs.
			clips.push_back({std::move(clip), source->second, lane, translatedFirst, translatedLast, trim});
		}
	if (clips.empty()) throw std::invalid_argument("There is no Tracktion clipboard audio");

	auto tracks = te::getAudioTracks(*s.edit);
	const auto firstTrack = tracks.indexOf(&s.track(trackId));
	const auto trackEnd = firstTrack + selection.getNumChildren();
	const auto media = s.requireMediaDirectory();
	std::map<juce::File, juce::String> adopted;
	std::vector<juce::File> addedFiles;
	const auto reportPlacements = mode == RangePasteMode::overlap && selection.getNumChildren() == 1 && clips.size() <= pasteReplyLimit;
	te::Clip::Array inserted;
	bool editing = false;
	try
	{
		for (auto& clip : clips)
		{
			auto found = adopted.find(clip.source);
			if (found == adopted.end())
			{
				if (ownedMediaFile(mediaRoot, mediaReference(clip.source)) != clip.source)
					throw std::invalid_argument(invalidClip);
				auto target = media.getChildFile(clip.source.getFileName());
				if (target.isSymbolicLink() || !matchingWaveContent(target, clip.source))
				{
					while (target.exists() || target.isSymbolicLink()) target = media.getChildFile(juce::Uuid().toString() + ".wav");
					addedFiles.push_back(target);
					copyOwnedWave(clip.source, target, "Cannot adopt the clipboard media");
				}
				found = adopted.emplace(clip.source, mediaReference(target)).first;
			}
			clip.state.setProperty(te::IDs::source, found->second, nullptr);
		}
		s.begin("Paste time range");
		editing = true;
		while (tracks.size() < trackEnd)
		{
			auto track = s.edit->insertNewAudioTrack(te::TrackInsertPoint::getEndOfTracks(*s.edit), nullptr);
			if (!track) throw std::invalid_argument("Tracktion could not add a clipboard track");
			track->setName(selection.getChild(tracks.size() - firstTrack)["name"].toString());
			tracks.add(track.get());
		}
		if (mode != RangePasteMode::overlap)
		{
			const auto all = mode == RangePasteMode::insertAll;
			for (int index = all ? 0 : firstTrack; index < (all ? tracks.size() : trackEnd); ++index)
			{
				auto& track = *tracks[index];
				te::Clip::Array tails;
				for (auto* clip : track.getClips())
					if (tracktion::toSamples(clip->getPosition().getEnd(), s.sampleRate) > start) tails.add(clip);
				for (auto* clip : tails)
				{
					const auto first = tracktion::toSamples(clip->getPosition().getStart(), s.sampleRate);
					auto* right = first < start ? track.splitClip(*clip, at) : clip;
					if (!right) throw std::invalid_argument("Tracktion could not split a clip at the paste position");
					right->setPositionForSampleMove(s.clipPlacement(*right, std::max(first, start) + width));
				}
				for (auto* parameter : trackAutomationParameters(track))
				{
					if (!parameter || parameter->getCurve().getNumPoints() == 0) continue;
					auto& curve = parameter->getCurve();
					const auto last = tracktion::toSamples(curve.getLength(), s.sampleRate);
					if (last < start) continue;
					static_cast<void>(s.position(last + width));
					curve.insertTimePreservingShape(*parameter, at, width, s.sampleRate, &s.edit->getUndoManager());
				}
			}
		}
		for (auto& clip : clips)
		{
			const auto copy = te::ClipCopy::fromClipboardState(clip.state, false).withNewItemID(*s.edit);
			auto* item = te::insertClipCopy(*tracks[firstTrack + clip.lane], copy);
			if (!item) throw std::invalid_argument("Tracktion could not insert a clipboard clip");
			const auto previous = item->getPosition();
			tracktion::TimeRange range{s.position(start + clip.first), s.position(start + clip.last)};
			const auto cropped = clip.sourceTrim != 0
				|| tracktion::toSamples(previous.getLength(), s.sampleRate) > clip.last - clip.first;
			const auto stretchSpan = cropped ? te::soundscaper_split_stretch::capture(*item) : std::nullopt;
			const auto trim = tracktion::TimeDuration::fromSamples(clip.sourceTrim, rate);
			if (stretchSpan)
			{
				// A rate conversion can round the retained tail up to the destination frame.
				const auto tail = range.getStart() + (previous.getLength() - trim);
				if (tail < range.getEnd() && tracktion::toSamples(tail, s.sampleRate) == start + clip.last)
					range = range.withEnd(tail);
			}
			item->setPositionPreservingGainFades({range, previous.offset + trim});
			te::soundscaper_split_stretch::store(*item, stretchSpan);
			if (reportPlacements) inserted.add(item);
		}
		s.commit();
	}
	catch (...)
	{
		if (editing) s.rollback();
		for (const auto& added : addedFiles) added.deleteFile();
		throw;
	}

	// The transaction dispatches Tracktion's pending clip ordering before we read the final indices.
	std::vector<IndexedClip> placements;
	placements.reserve(static_cast<std::size_t>(inserted.size()));
	for (auto* item : inserted)
	{
		auto placement = describeClipPlacement(*tracks[firstTrack], *item, s.sampleRate);
		if (!placement) return {};
		placements.push_back(std::move(*placement));
	}
	std::ranges::sort(placements, {}, &IndexedClip::index);
	return placements;
}
}
