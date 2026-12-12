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

} // namespace

int main()
{
	if (check(Fixture::stable, SOUNDSCAPER_PRO_OK) && check(Fixture::changing, SOUNDSCAPER_PRO_OK)
		&& check(Fixture::empty, SOUNDSCAPER_PRO_PLUGIN_MALFORMED)
		&& check(Fixture::oversized, SOUNDSCAPER_PRO_PLUGIN_MALFORMED)
		&& check(Fixture::unreadable, SOUNDSCAPER_PRO_PLUGIN_UNREADABLE)) return 0;
	std::fputs("Professional peer scan check failed.\n", stderr);
	return 1;
}
