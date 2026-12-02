// SPDX-License-Identifier: AGPL-3.0-only
#pragma once

extern "C" {
#include <libavformat/avio.h>
#include <libavutil/error.h>
}

#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <stdexcept>
#include <string>
#include <system_error>
#include <utility>

namespace framescaper::media {

class media_failure final : public std::runtime_error {
public:
	media_failure(std::string code, std::string message, const int exit_code = 70)
		: std::runtime_error(std::move(message)), code_{std::move(code)}, exit_code_{exit_code} {}
	[[nodiscard]] const std::string& code() const noexcept { return code_; }
	[[nodiscard]] int exit_code() const noexcept { return exit_code_; }
private:
	std::string code_;
	int exit_code_;
};

class exclusive_output final {
public:
	exclusive_output(std::filesystem::path path, const std::uint64_t maximum_bytes)
		: path_{std::move(path)}, maximum_bytes_{maximum_bytes} {
#if defined(_WIN32)
		if (_wfopen_s(&file_, path_.c_str(), L"wbxN") != 0 || file_ == nullptr) {
#else
		file_ = std::fopen(path_.c_str(), "wbx");
		if (file_ == nullptr) {
#endif
			throw media_failure("output-create", "The authenticated output could not be created exclusively.", 74);
		}
	}
	exclusive_output(const exclusive_output&) = delete;
	exclusive_output& operator=(const exclusive_output&) = delete;
	~exclusive_output() {
		if (file_ != nullptr) std::fclose(file_);
		if (!committed_) { std::error_code ignored; std::filesystem::remove(path_, ignored); }
	}

	void write(const void* bytes, const std::size_t count) {
		if (!try_write(bytes, count)) throw media_failure("output-limit", "The media output exceeded its exact byte grant.", 74);
	}
	[[nodiscard]] bool try_write(const void* bytes, const std::size_t count) noexcept {
		return append(bytes, count) == 0;
	}
	[[nodiscard]] int append(const void* bytes, const std::size_t count) noexcept {
		const auto current = tell();
		if (failed_ || current < 0 || static_cast<std::uint64_t>(current) > maximum_bytes_
			|| count > maximum_bytes_ - static_cast<std::uint64_t>(current)) {
			failed_ = true;
			return AVERROR(ENOSPC);
		}
		if (count > 0 && std::fwrite(bytes, 1, count, file_) != count) {
			failed_ = true;
			return AVERROR(EIO);
		}
		const auto position = tell();
		if (position < 0) { failed_ = true; return AVERROR(EIO); }
		high_water_ = std::max(high_water_, static_cast<std::uint64_t>(position));
		return 0;
	}
	[[nodiscard]] std::int64_t seek(const std::int64_t offset, const int whence) noexcept {
		if (whence == AVSEEK_SIZE) return static_cast<std::int64_t>(high_water_);
#if defined(_WIN32)
		if (_fseeki64(file_, offset, whence) != 0) return AVERROR(errno);
#else
		if (fseeko(file_, static_cast<off_t>(offset), whence) != 0) return AVERROR(errno);
#endif
		return tell();
	}
	[[nodiscard]] std::uint64_t position() const {
		const auto result = tell();
		if (result < 0) throw media_failure("output-position", "The media output position is unavailable.", 74);
		return static_cast<std::uint64_t>(result);
	}
	void patch_u64(const std::uint64_t offset, const std::uint64_t value) {
		const auto restore = position();
		if (seek(static_cast<std::int64_t>(offset), SEEK_SET) < 0) throw media_failure("output-seek", "The frame pack cannot be finalized.", 74);
		write_u64(value);
		if (seek(static_cast<std::int64_t>(restore), SEEK_SET) < 0) throw media_failure("output-seek", "The frame pack cannot restore its end position.", 74);
	}
	void write_u32(const std::uint32_t value) { write_integer(value); }
	void write_u64(const std::uint64_t value) { write_integer(value); }
	void write_i64(const std::int64_t value) { write_integer(static_cast<std::uint64_t>(value)); }
	void close_for_verification() {
		flush();
		const auto status = std::fclose(file_);
		file_ = nullptr;
		if (status != 0) throw media_failure("output-flush", "The media output could not be closed.", 74);
	}
	void commit() {
		if (file_ != nullptr) flush();
		committed_ = true;
	}
	[[nodiscard]] std::uint64_t byte_length() const noexcept { return high_water_; }
	[[nodiscard]] const std::filesystem::path& path() const noexcept { return path_; }

private:
	void flush() {
		if (failed_ || std::fflush(file_) != 0) {
			throw media_failure("output-flush", "The media output could not be flushed.", 74);
		}
	}
	template<typename Integer> void write_integer(const Integer value) {
		std::array<std::uint8_t, sizeof(Integer)> bytes{};
		for (std::size_t index = 0; index < bytes.size(); ++index) {
			bytes[index] = static_cast<std::uint8_t>(value >> (index * 8U));
		}
		write(bytes.data(), bytes.size());
	}
	[[nodiscard]] std::int64_t tell() const noexcept {
#if defined(_WIN32)
		return _ftelli64(file_);
#else
		return static_cast<std::int64_t>(ftello(file_));
#endif
	}
	std::filesystem::path path_;
	std::uint64_t maximum_bytes_{};
	std::uint64_t high_water_{};
	std::FILE* file_{};
	bool failed_{};
	bool committed_{};
};

} // namespace framescaper::media
