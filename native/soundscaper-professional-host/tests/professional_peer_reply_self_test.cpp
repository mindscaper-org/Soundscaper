/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_peer_codec.h"

#include <array>
#include <cstdio>
#include <memory>

namespace {

bool checkReply()
{
	soundscaper::professional::codec::Writer reply;
	if (!reply.byte(2u) || !reply.byte(3u) || !reply.unsigned32(5u)) return false;
	const auto *storage = reply.bytes().data();
	const auto body = std::move(reply).takeBytes();
	if (body.data() != storage) return false;

	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> file(std::tmpfile(), std::fclose);
	if (!file || soundscaper::professional::codec::writeFrame(file.get(), {})
		|| !soundscaper::professional::codec::writeFrame(file.get(), body)) return false;
	constexpr std::array<uint8_t, 14> expected{ 'M', '5', 'F', '2', 6, 0, 0, 0, 2, 3, 5, 0, 0, 0 };
	std::array<uint8_t, expected.size()> actual{};
	return std::fseek(file.get(), 0, SEEK_SET) == 0
		&& std::fread(actual.data(), 1u, actual.size(), file.get()) == actual.size()
		&& actual == expected && std::fgetc(file.get()) == EOF;
}

} // namespace

int main()
{
	if (checkReply()) return 0;
	std::fputs("Professional peer frame write or reply ownership check failed.\n", stderr);
	return 1;
}
