/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_peer_scan.h"

#include <cstdio>
#include <cstring>

namespace {

enum class Fixture { stable, changing, empty, oversized, unreadable };
Fixture activeFixture = Fixture::stable;
std::size_t scans = 0u;

} // namespace

soundscaper_pro_status soundscaper_pro_plugin_scan(const char *, const char *,
	soundscaper_pro_plugin_description *rows, std::size_t capacity, std::size_t *written)
{
	++scans;
	if (activeFixture == Fixture::unreadable) return SOUNDSCAPER_PRO_PLUGIN_UNREADABLE;
	if (activeFixture == Fixture::empty) {
		*written = 0u;
		return SOUNDSCAPER_PRO_OK;
	}
	if (activeFixture == Fixture::oversized) {
		*written = SOUNDSCAPER_PRO_MAX_PLUGIN_DESCRIPTORS + 1u;
		return SOUNDSCAPER_PRO_OK;
	}
	*written = activeFixture == Fixture::changing && scans > 1u ? 2u : 1u;
	if (!rows || capacity == 0u) return SOUNDSCAPER_PRO_OK;
	if (capacity < *written) return SOUNDSCAPER_PRO_FORMAT_REFUSED;
	rows[0] = {};
	std::memcpy(rows[0].stable_id, "fixture", sizeof("fixture"));
	return SOUNDSCAPER_PRO_OK;
}

namespace {

bool check(Fixture fixture, soundscaper_pro_status expected)
{
	activeFixture = fixture;
	scans = 0u;
	std::vector<soundscaper_pro_plugin_description> rows;
	const auto status = soundscaper::professional::scanPeerPlugin("clap", "fixture.clap", rows);
	return scans == 1u && status == expected && (status == SOUNDSCAPER_PRO_OK
		? rows.size() == 1u && std::strcmp(rows[0].stable_id, "fixture") == 0 : rows.empty());
}

bool checkDescription(soundscaper_pro_status status, uint32_t expectedOutputs)
{
	soundscaper_pro_plugin_description description{};
	description.status = status;
	std::memcpy(description.format, "clap", sizeof("clap"));
	std::memcpy(description.stable_id, "fixture", sizeof("fixture"));
	std::memcpy(description.name, "Fixture", sizeof("Fixture"));
	std::memcpy(description.vendor, "Vendor", sizeof("Vendor"));
	std::memcpy(description.version, "1", sizeof("1"));
	description.output_channels = 2u;
	description.is_instrument = 1u;
	soundscaper::professional::codec::Writer writer;
	if (!soundscaper::professional::writePeerPluginDescription(writer, description)) return false;
	soundscaper::professional::codec::Reader reader(writer.bytes());
	std::string text;
	for (auto field = 0u; field < 5u; ++field) if (!reader.text(text)) return false;
	uint32_t inputs = 0u, outputs = 0u, instrument = 0u, latency = 0u;
	return reader.unsigned32(inputs) && inputs == 0u
		&& reader.unsigned32(outputs) && outputs == expectedOutputs
		&& reader.unsigned32(instrument) && instrument == 1u
		&& reader.unsigned32(latency) && latency == 0u && reader.done();
}

} // namespace

int main()
{
	if (check(Fixture::stable, SOUNDSCAPER_PRO_OK) && check(Fixture::changing, SOUNDSCAPER_PRO_OK)
		&& check(Fixture::empty, SOUNDSCAPER_PRO_PLUGIN_MALFORMED)
		&& check(Fixture::oversized, SOUNDSCAPER_PRO_PLUGIN_MALFORMED)
		&& check(Fixture::unreadable, SOUNDSCAPER_PRO_PLUGIN_UNREADABLE)
		&& checkDescription(SOUNDSCAPER_PRO_OK, 2u)
		&& checkDescription(SOUNDSCAPER_PRO_FORMAT_REFUSED, 0u)) return 0;
	std::fputs("Professional peer scan check failed.\n", stderr);
	return 1;
}
