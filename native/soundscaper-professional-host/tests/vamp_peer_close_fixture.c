/* SPDX-License-Identifier: AGPL-3.0-only */

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

static size_t read_frame(unsigned char *body, size_t capacity)
{
	unsigned char header[8];
	if (fread(header, 1, sizeof(header), stdin) != sizeof(header)
		|| memcmp(header, "M5A1", 4) != 0) return 0;
	const uint32_t size = (uint32_t)header[4] | (uint32_t)header[5] << 8
		| (uint32_t)header[6] << 16 | (uint32_t)header[7] << 24;
	return size <= capacity && fread(body, 1, size, stdin) == size ? size : 0;
}

static bool reply(unsigned char operation, unsigned char status, const char *detail)
{
	const size_t length = strlen(detail);
	const unsigned char header[] = {
		'M', '5', 'A', '1', (unsigned char)(10 + length), 0, 0, 0,
		1, operation, status, 0, 0, 0, (unsigned char)length, 0, 0, 0,
	};
	return fwrite(header, 1, sizeof(header), stdout) == sizeof(header)
		&& fwrite(detail, 1, length, stdout) == length && fflush(stdout) == 0;
}

int main(void)
{
	unsigned char body[32768];
	const size_t length = read_frame(body, sizeof(body));
	if (length < 15 || body[0] != 1 || body[1] != 2) return 1;
	/* The request ends with the fixture's seven-byte identifier and Float64 sample clock. */
	const unsigned char *identifier = body + length - 15;
	const bool blocked = memcmp(identifier, "blocked", 7) == 0;
	const bool crashed = memcmp(identifier, "crashed", 7) == 0;
	if (!reply(2, 4, "Fixture analyzer was not found.")) return 2;
	if (read_frame(body, sizeof(body)) != 2 || body[0] != 1 || body[1] != 7) return 3;
	if (crashed) return 7;
	if (!blocked) return reply(7, 0, "") ? 0 : 4;
	if (!reply(7, 5, "Fixture close was refused.")) return 5;
	/* Keep the child alive until the host terminates the refused session. */
	(void)getchar();
	return 6;
}
