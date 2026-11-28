// SPDX-License-Identifier: AGPL-3.0-only

#include "project_archive.h"
#include "session_state.h"
#include "staged_file_output.h"

#include <algorithm>
#include <set>
#include <stdexcept>

namespace soundscaper::tracktion_backend
{
namespace
{
bool isProjectMediaPath(const juce::String& path)
{
	return path.startsWith("media/") && path.length() == 42 && path.endsWith(".wav")
	    && path.substring(6, 38).containsOnly("0123456789abcdef");
}

std::string describeLimit(std::int64_t bytes)
{
	constexpr auto mebibyte = 1024 * 1024;
	if (bytes % mebibyte == 0) return std::to_string(bytes / mebibyte) + " MiB";
	return std::to_string(bytes) + " bytes";
}
}

void extractProjectArchive(const juce::File& archive, const juce::File& directory, ProjectArchiveLimits limits)
{
	if (!archive.existsAsFile() || archive.isSymbolicLink() || archive.getSize() == 0
	    || directory.exists() || directory.isSymbolicLink() || limits.expandedBytes <= 0 || limits.zipBytes <= 0)
		throw std::invalid_argument("The Tracktion archive or its staging directory is invalid");
	if (archive.getSize() > limits.zipBytes)
		throw std::invalid_argument("The Tracktion ZIP file exceeds " + describeLimit(limits.zipBytes));

	juce::FileInputStream archiveInput(archive);
	if (!archiveInput.openedOk())
		throw std::invalid_argument("Cannot read the Tracktion ZIP file");
	juce::ZipFile zip(archiveInput);
	std::set<juce::String> names;
	auto remaining = limits.expandedBytes;
	for (int index = 0; index < zip.getNumEntries(); ++index)
	{
		const auto* entry = zip.getEntry(index);
		if (!entry || entry->isSymbolicLink || entry->uncompressedSize < 0 || entry->uncompressedSize > remaining)
			throw std::invalid_argument("The Tracktion archive exceeds its expansion bound or contains an invalid entry");
		const auto& name = entry->filename;
		if (name != "project.tracktionedit" && name != "project_info.json" && !isProjectMediaPath(name))
			throw std::invalid_argument("The Tracktion archive contains an unsupported project path");
		if (!names.insert(name).second)
			throw std::invalid_argument("The Tracktion archive contains duplicate project paths");
		remaining -= entry->uncompressedSize;
	}
	if (!names.contains("project.tracktionedit"))
		throw std::invalid_argument("The Tracktion archive is missing its Edit file");
	if (directory.createDirectory().failed())
		throw std::runtime_error("Cannot create a Tracktion archive staging directory");

	try
	{
		if (directory.getChildFile("media").createDirectory().failed())
			throw std::runtime_error("Cannot create the Tracktion archive media directory");
		constexpr int blockBytes = 128 * 1024;
		juce::HeapBlock<char> buffer(blockBytes);
		for (int index = 0; index < zip.getNumEntries(); ++index)
		{
			const auto& entry = *zip.getEntry(index);
			std::unique_ptr<juce::InputStream> input(zip.createStreamForEntry(index));
			const auto target = directory.getChildFile(entry.filename);
			juce::FileOutputStream output(target, 0);
			if (!input || output.failedToOpen())
				throw std::runtime_error("Cannot extract a Tracktion archive entry");
			for (auto bytes = entry.uncompressedSize; bytes > 0;)
			{
				const auto read = input->read(buffer.getData(), static_cast<int>(std::min<juce::int64>(bytes, blockBytes)));
				if (read <= 0)
					throw std::invalid_argument("The Tracktion archive entry does not match its declared size");
				if (!output.write(buffer.getData(), static_cast<std::size_t>(read)))
					throw std::runtime_error("Cannot write a Tracktion archive entry");
				bytes -= read;
			}
			char trailing = 0;
			if (input->read(&trailing, 1) != 0)
				throw std::invalid_argument("The Tracktion archive entry does not match its declared size");
			output.flush();
			if (output.getStatus().failed())
				throw std::runtime_error("Cannot write a Tracktion archive entry");
		}
	}
	catch (...)
	{
		directory.deleteRecursively();
		throw;
	}
}

void Session::archive(Revision expected, const juce::File& output, ProjectArchiveLimits limits)
{
	auto& s = *state;
	s.checkRevision(expected);
	if (output.exists() || output.isSymbolicLink() || !output.hasFileExtension("zip"))
		throw std::invalid_argument("Archive requires a new ZIP file");

	auto remaining = limits.expandedBytes;
	const auto accountEntry = [&](std::int64_t bytes) {
		if (bytes < 0 || bytes > remaining)
			throw std::invalid_argument("The project exceeds the ZIP archive's " + describeLimit(limits.expandedBytes) + " uncompressed limit");
		remaining -= bytes;
	};
	const juce::TemporaryFile snapshot(".tracktionedit");
	if (!te::EditFileOperations::writeStandaloneXml(*s.edit, snapshot.getFile(), requireReopenableEditSize))
		throw std::invalid_argument("Cannot stage the Tracktion archive Edit");
	static constexpr char archiveInfo[] = "{\"archive_type\":1}";
	accountEntry(snapshot.getFile().getSize());
	accountEntry(sizeof(archiveInfo) - 1);
	juce::ZipFile::Builder archive;
	archive.addFile(snapshot.getFile(), 1, "project.tracktionedit");
	archive.addEntry(std::make_unique<juce::MemoryInputStream>(archiveInfo, sizeof(archiveInfo) - 1, false), 1,
	                 "project_info.json", juce::Time::getCurrentTime());

	// The Edit already refers to owned relative media. Pack those references
	// directly and exclude caches, files left by undo, and unrelated contents.
	std::set<juce::String> references;
	std::set<juce::File> sources;
	for (auto* track : te::getAudioTracks(*s.edit))
		for (auto* clip : track->getClips())
		{
			if (isInlineMidiClip(*clip)) continue;
			const auto& reference = clip->getSourceFileReference();
			if (references.insert(reference.source.get()).second) sources.insert(reference.getFile());
		}
	for (const auto& file : sources)
	{
		const auto path = juce::String(mediaDirectory) + "/" + file.getFileName();
		if (file == juce::File{} || ownedMediaFile(s.directory, path) != file || !hasReadableWaveFrames(file))
			throw std::invalid_argument("The Tracktion project media is unavailable");
		accountEntry(file.getSize());
		archive.addFile(file, 1, path);
	}

	juce::TemporaryFile staging(output);
	{
		StagedFileOutput stream(staging.getFile(), limits.zipBytes);
		const auto written = stream.ready() && archive.writeToStream(stream, nullptr);
		if (stream.exceededSizeLimit())
			throw std::invalid_argument("The project exceeds the ZIP file size limit of " + describeLimit(limits.zipBytes));
		if (!written || !stream.complete())
			throw std::invalid_argument("Cannot write a complete Tracktion archive");
	}
	if (!staging.overwriteTargetFileWithTemporary())
		throw std::invalid_argument("Cannot publish the Tracktion archive");
}
}
