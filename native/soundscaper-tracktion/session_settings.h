// SPDX-License-Identifier: AGPL-3.0-only

#pragma once

#include <tracktion_engine/tracktion_engine.h>

#include <stdexcept>

namespace soundscaper::tracktion_backend
{
namespace te = tracktion::engine;

inline void ensureDirectory(const juce::File& directory)
{
	if (!directory.createDirectory().wasOk() || directory.isSymbolicLink())
		throw std::runtime_error("Cannot create a Tracktion directory");
}

class HeadlessSettings final : public te::PropertyStorage
{
public:
	HeadlessSettings(const juce::File& directory, bool streamedMedia)
		: te::PropertyStorage("Soundscaper Tracktion"), directory(directory), streamedMedia(streamedMedia)
	{
		ensureDirectory(directory);
	}

	juce::File getAppPrefsFolder() override { return directory; }
	juce::var getProperty(te::SettingID setting, const juce::var& defaultValue) override
	{
		// Mapping a streamed file reads its window eagerly in WasmFS.
		if (streamedMedia && setting == te::SettingID::cacheSizeSamples) return 8'192;
		return te::PropertyStorage::getProperty(setting, defaultValue);
	}
	void setProperty(te::SettingID setting, const juce::var& value) override
	{
		if (!streamedMedia || setting != te::SettingID::cacheSizeSamples) te::PropertyStorage::setProperty(setting, value);
	}

private:
	juce::File directory;
	const bool streamedMedia;
};
}
