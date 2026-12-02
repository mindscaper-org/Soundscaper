/* SPDX-License-Identifier: AGPL-3.0-only */

#define _POSIX_C_SOURCE 200809L
#include <time.h>
#include <libavutil/parseutils.h>

/* The closed codec has no host time zone. Its only calendar interpretation is UTC. */
struct tm *__wrap_localtime_r(const time_t *clock, struct tm *result) {
	return gmtime_r(clock, result);
}

time_t __wrap_mktime(struct tm *value) {
	return av_timegm(value);
}
