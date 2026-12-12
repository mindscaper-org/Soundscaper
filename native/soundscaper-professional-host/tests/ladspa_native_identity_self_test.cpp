/* SPDX-License-Identifier: AGPL-3.0-only */

#include "ladspa_plugin_metadata.h"
#include <chrono>
#include <cstdio>
#include <filesystem>

#define REQUIRE(expression) do { if (!(expression)) { std::fprintf(stderr, "LADSPA identity check failed at line %d: %s\n", __LINE__, #expression); return 1; } } while (false)

int main(int argc, char **argv)
{
	if (argc != 2) return 2;
	soundscaper::LadspaDescriptorReader reader;
	soundscaper::LadspaAudioTopology ports;
	int32_t nativeId = 0;
	REQUIRE(reader.read(argv[1], 0, nativeId, &ports) == SOUNDSCAPER_PRO_OK);
	REQUIRE(nativeId == 424242); // The native UniqueID is not JUCE's descriptor index (0).
	REQUIRE(ports.inputs == 2u && ports.outputs == 2u);
	const auto directory = std::filesystem::temp_directory_path() / ("soundscaper-ladspa-id-"
		+ std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()));
	REQUIRE(std::filesystem::create_directory(directory));
	struct Cleanup {
		std::filesystem::path directory;
		~Cleanup() { std::error_code ignored; std::filesystem::remove_all(directory, ignored); }
	} cleanup{directory};
	const auto snapshot = directory / std::filesystem::path(argv[1]).filename();
	std::filesystem::copy_file(argv[1], snapshot);
	const auto copiedPath = snapshot.string();
	int32_t movedId = 0;
	REQUIRE(reader.read(copiedPath.c_str(), 0, movedId) == SOUNDSCAPER_PRO_OK);
	REQUIRE(nativeId == movedId);
	REQUIRE(reader.read(copiedPath.c_str(), 1, movedId, &ports) == SOUNDSCAPER_PRO_OK);
	REQUIRE(movedId == 424243);
	REQUIRE(ports.inputs == 1u && ports.outputs == 1u);
	REQUIRE(reader.read(copiedPath.c_str(), 2, movedId, &ports) == SOUNDSCAPER_PRO_PLUGIN_MALFORMED);
	REQUIRE(movedId == 424243 && ports.inputs == 1u && ports.outputs == 1u);
	REQUIRE(reader.read(copiedPath.c_str(), 0, movedId) == SOUNDSCAPER_PRO_OK);
	REQUIRE(reader.read((directory / "missing.so").string().c_str(), 0, movedId) == SOUNDSCAPER_PRO_PLUGIN_UNREADABLE);
	REQUIRE(reader.read(argv[1], 1, movedId) == SOUNDSCAPER_PRO_OK && movedId == 424243);
	return 0;
}
