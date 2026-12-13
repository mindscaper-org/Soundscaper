/* SPDX-License-Identifier: AGPL-3.0-only */

#include "professional_peer_codec.h"

#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <vector>

namespace {

using soundscaper::professional::codec::FrameBuffer;
using soundscaper::professional::codec::FrameReadStatus;
using soundscaper::professional::codec::writeFrame;
using soundscaper::professional::codec::writeReplyFrame;

bool matches(const FrameBuffer &frame, const std::vector<uint8_t> &expected)
{
	const auto bytes = frame.bytes();
	return std::equal(bytes.begin(), bytes.end(), expected.begin(), expected.end());
}

bool checkRequestBuffer()
{
	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> file(std::tmpfile(), std::fclose);
	const std::vector<uint8_t> pcm(2062u, 0x5au);
	const std::vector<uint8_t> latency{2u, 4u};
	if (!file || !writeFrame(file.get(), pcm) || !writeFrame(file.get(), latency)
		|| !writeFrame(file.get(), pcm) || std::fseek(file.get(), 0, SEEK_SET) != 0) return false;
	FrameBuffer body(pcm.size());
	if (body.read(file.get()) != FrameReadStatus::ready || !matches(body, pcm)) return false;
	const auto *storage = body.bytes().data();
	body.reset();
	if (!body.bytes().empty() || body.read(file.get()) != FrameReadStatus::ready
		|| !matches(body, latency) || body.bytes().data() != storage) return false;
	body.reset();
	if (body.read(file.get()) != FrameReadStatus::ready || !matches(body, pcm)
		|| body.bytes().data() != storage || body.read(file.get()) != FrameReadStatus::cleanEof) return false;
	FrameBuffer limited(latency.size());
	if (std::fseek(file.get(), 0, SEEK_SET) != 0 || limited.read(file.get()) != FrameReadStatus::ready
		|| !matches(limited, pcm)) return false;
	limited.reset();
	return limited.bytes().empty() && limited.bytes().data() == nullptr
		&& limited.read(file.get()) == FrameReadStatus::ready && matches(limited, latency);
}

bool rejectsMalformedFrame(const std::vector<uint8_t> &wire, FrameBuffer &body)
{
	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> file(std::tmpfile(), std::fclose);
	return file && std::fwrite(wire.data(), 1u, wire.size(), file.get()) == wire.size()
		&& std::fseek(file.get(), 0, SEEK_SET) == 0
		&& body.read(file.get()) == FrameReadStatus::malformed;
}

bool checkRejectedRequests()
{
	using soundscaper::professional::codec::encode32;
	using soundscaper::professional::codec::maximumFrameBytes;
	const std::vector<uint8_t> existing{2u, 4u};
	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> initial(std::tmpfile(), std::fclose);
	FrameBuffer body;
	if (!initial || !writeFrame(initial.get(), existing) || std::fseek(initial.get(), 0, SEEK_SET) != 0
		|| body.read(initial.get()) != FrameReadStatus::ready || !matches(body, existing)) return false;
	std::vector<uint8_t> prefix{'M', '5', 'F', '2', 2u, 0u, 0u, 0u};
	while (prefix.size() > 1u) {
		prefix.pop_back();
		if (!rejectsMalformedFrame(prefix, body) || !matches(body, existing)) return false;
	}
	std::vector<uint8_t> oversized{'M', '5', 'F', '2', 0u, 0u, 0u, 0u};
	encode32(oversized.data() + 4u, static_cast<uint32_t>(maximumFrameBytes + 1u));
	return rejectsMalformedFrame(oversized, body) && matches(body, existing)
		&& rejectsMalformedFrame({'M', '5', 'F', '2', 2u, 0u, 0u, 0u, 2u}, body)
		&& body.bytes().empty();
}

bool checkReply()
{
	soundscaper::professional::codec::Writer reply;
	if (!reply.byte(2u) || !reply.byte(3u) || !reply.unsigned32(5u)) return false;

	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> file(std::tmpfile(), std::fclose);
	if (!file || writeFrame(file.get(), {}) || !writeFrame(file.get(), reply.bytes())) return false;
	constexpr std::array<uint8_t, 14> expected{ 'M', '5', 'F', '2', 6, 0, 0, 0, 2, 3, 5, 0, 0, 0 };
	std::array<uint8_t, expected.size()> actual{};
	return std::fseek(file.get(), 0, SEEK_SET) == 0
		&& std::fread(actual.data(), 1u, actual.size(), file.get()) == actual.size()
		&& actual == expected && std::fgetc(file.get()) == EOF;
}

bool checkReplyStorage()
{
	soundscaper::professional::codec::Writer reply;
	reply.reserveAdditional(64u);
	if (!reply.unsigned32(5u)) return false;
	const auto retainedBytes = reply.bytes().capacity();
	const auto *storage = reply.bytes().data();
	reply.reset(retainedBytes);
	if (!reply.bytes().empty() || !reply.byte(2u) || reply.bytes().data() != storage
		|| reply.bytes() != std::vector<uint8_t>{2u}) return false;

	reply.reserveAdditional(retainedBytes);
	reply.reset(retainedBytes);
	return reply.bytes().empty() && reply.bytes().capacity() == 0u
		&& reply.unsigned32(3u) && reply.bytes() == std::vector<uint8_t>{3u, 0u, 0u, 0u};
}

bool checkPluginReply()
{
	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> file(std::tmpfile(), std::fclose);
	constexpr std::array<uint8_t, 4> pcm{0u, 0u, 0u, 0x80u};
	constexpr char refused[] = "refused";
	if (!file || !writeReplyFrame(file.get(), 2u, 3u, 0u, pcm.data(), pcm.size())
		|| !writeReplyFrame(file.get(), 2u, 7u, 0u, nullptr, 0u)
		|| !writeReplyFrame(file.get(), 2u, 2u, 6u, refused, sizeof(refused) - 1u)
		|| std::fseek(file.get(), 0, SEEK_SET) != 0) return false;
	FrameBuffer body;
	return body.read(file.get()) == FrameReadStatus::ready
		&& matches(body, {2u, 3u, 0u, 0u, 0u, 0u, 4u, 0u, 0u, 0u, 0u, 0u, 0u, 0x80u})
		&& body.read(file.get()) == FrameReadStatus::ready
		&& matches(body, {2u, 7u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u})
		&& body.read(file.get()) == FrameReadStatus::ready
		&& matches(body, {2u, 2u, 6u, 0u, 0u, 0u, 7u, 0u, 0u, 0u, 'r', 'e', 'f', 'u', 's', 'e', 'd'})
		&& body.read(file.get()) == FrameReadStatus::cleanEof;
}

bool checkPluginReplyBoundary()
{
	using soundscaper::professional::codec::maximumFrameBytes;
	const std::unique_ptr<std::FILE, int (*)(std::FILE *)> file(std::tmpfile(), std::fclose);
	const std::vector<uint8_t> maximum(maximumFrameBytes - 10u, 0x5au);
	return file
		&& !writeReplyFrame(file.get(), 2u, 3u, 0u, maximum.data(), maximum.size() + 1u)
		&& std::ftell(file.get()) == 0
		&& writeReplyFrame(file.get(), 2u, 3u, 0u, maximum.data(), maximum.size())
		&& std::ftell(file.get()) == static_cast<long>(maximumFrameBytes + 8u);
}

} // namespace

int main()
{
	if (checkReply() && checkReplyStorage() && checkRequestBuffer() && checkRejectedRequests()
		&& checkPluginReply() && checkPluginReplyBoundary()) return 0;
	std::fputs("Professional peer framing or storage ownership check failed.\n", stderr);
	return 1;
}
