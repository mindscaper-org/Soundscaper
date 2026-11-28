// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include "session_test_support.h"

namespace soundscaper::tracktion_backend::test
{
inline void verifyBrowserSaveReuse(const juce::File& root)
{
	const auto project = root.getChildFile("browser-save-project");
	const auto settings = root.getChildFile("browser-save-settings");
	const auto editFile = project.getChildFile("project.tracktionedit");
	const auto source = root.getChildFile("browser-save-source.wav");
	writeFixture(source);
	Session session(project, settings, OpenMode::create, 48'000);
	const auto track = readProjectSnapshot(session).tracks.front().id;
	session.insertAudio(0, track, source, 0, 0, std::nullopt);
	const auto revision = session.revision();
	std::vector<std::string> media;
	session.save(revision, &media);
	const auto savedFile = editFile.getFileIdentifier();
	const auto xml = editFile.loadFileAsString();
	const auto initialMedia = media;
	require(savedFile != 0 && media.size() == 1 && !xml.isEmpty(), "browser save publishes its Edit and media");

	session.save(revision, &media);
	require(editFile.getFileIdentifier() == savedFile && editFile.loadFileAsString() == xml && media == initialMedia,
	        "a repeated browser save reuses the same complete staged Edit");
	session.seek(600);
	require(session.revision() == revision, "transport position is independent of the edit revision");
	session.save(revision, &media);
	const auto movedFile = editFile.getFileIdentifier();
	const auto edit = juce::parseXML(editFile);
	const auto transport = edit ? edit->getChildByName("TRANSPORT") : nullptr;
	require(movedFile != savedFile && transport && transport->getDoubleAttribute("position") > 0.0 && media == initialMedia,
	        "a transport-only change is serialized at the same revision");
	session.save(revision, &media);
	require(editFile.getFileIdentifier() == movedFile, "the new transport snapshot is reusable");

	require(editFile.deleteFile(), "remove the staged Edit");
	session.save(revision, &media);
	require(editFile.existsAsFile() && media == initialMedia, "a missing staged Edit is rewritten");
	const auto recreated = editFile.getFileIdentifier();
	session.save(revision);
	require(editFile.getFileIdentifier() != recreated, "desktop save continues to publish a complete new file");
}
}
