// SPDX-License-Identifier: AGPL-3.0-only

#include "session_state.h"

#include <map>
#include <set>

namespace soundscaper::tracktion_backend
{
juce::File ownedMediaFile(const juce::File& directory, const juce::String& reference)
{
	const auto relative = reference.replaceCharacter('\\', '/');
	if (!relative.startsWith("media/"))
		return {};
	const auto name = relative.substring(6);
	if (name.length() != 36 || !name.endsWith(".wav") || !name.dropLastCharacters(4).containsOnly("0123456789abcdef"))
		return {};
	const auto media = directory.getChildFile(mediaDirectory);
	const auto file = media.getChildFile(name);
	if (media.isSymbolicLink() || file.isSymbolicLink() || !file.existsAsFile())
		return {};
	return file;
}

namespace
{
struct EditMediaLoad
{
	const juce::File& directory;
	std::map<juce::String, juce::File> paths;
};

// Only synchronous construction on this thread can reuse these paths.
thread_local EditMediaLoad* loadingMedia = nullptr;

juce::File resolveEditMedia(const juce::File& directory, const juce::String& reference)
{
	if (!loadingMedia || loadingMedia->directory != directory)
		return ownedMediaFile(directory, reference);
	const auto [entry, inserted] = loadingMedia->paths.try_emplace(reference);
	if (inserted) entry->second = ownedMediaFile(directory, reference);
	return entry->second;
}
}

std::unique_ptr<te::Edit> Session::State::makeEdit(juce::ValueTree tree, te::Edit::EditRole role)
{
	EditMediaLoad load{directory, {}};
	const juce::ScopedValueSetter scope(loadingMedia, &load);
	return te::Edit::createEdit({
		.engine = engine,
		.editState = std::move(tree),
		.editProjectItemID = te::ProjectItemID::createNewID(te::ProjectID{}),
		.role = role,
		.editFileRetriever = [file = editFile] { return file; },
		.filePathResolver = [folder = directory](const juce::String& reference)
		{
			return resolveEditMedia(folder, reference);
		},
		.defaultMasterVolumedB = 0.0f,
	});
}

bool hasReadableWaveFrames(const juce::File& file)
{
	// A sync placeholder or incomplete WAV can still exist at the managed path.
	auto stream = file.createInputStream();
	if (!stream) return false;
	juce::WavAudioFormat wave;
	const std::unique_ptr<juce::AudioFormatReader> reader(wave.createReaderFor(stream.release(), true));
	return reader && reader->lengthInSamples > 0;
}

bool isInlineMidiClip(const te::Clip& clip)
{
	return clip.state.hasType(te::IDs::MIDICLIP) && clip.state[te::IDs::source].toString().isEmpty();
}

namespace
{
std::vector<juce::String> collectMediaReferences(const te::Edit& edit, const char* failure)
{
	std::vector<juce::String> references;
	std::set<juce::String> seen;
	for (auto* track : te::getAudioTracks(edit))
		for (auto* clip : track->getClips())
		{
			if (dynamic_cast<te::WaveAudioClip*>(clip) == nullptr)
			{
				if (isInlineMidiClip(*clip)) continue;
				throw std::invalid_argument(failure);
			}
			const auto& source = clip->getSourceFileReference().source.get();
			if (seen.insert(source).second) references.push_back(source);
		}
	return references;
}
}

void EditMediaReferences::requireAvailable(const char* failure, std::vector<std::string>* referencedMedia)
{
	if (changed.exchange(false)) references.reset();
	if (!references) references = collectMediaReferences(edit, failure);
	// Resolution and WAV validation remain live even when the Edit's references match.
	for (const auto& reference : *references)
	{
		const auto file = te::SourceFileReference::findFileFromString(edit, reference);
		if (!hasReadableWaveFrames(file)) throw std::invalid_argument(failure);
		if (referencedMedia) referencedMedia->push_back(file.getFileName().toStdString());
	}
}
}
