/* clockfix — test-rig shim for a kernel built without CONFIG_POSIX_TIMERS.
 *
 * The server and its clients load the native shim, which links WebKitGTK and
 * JavaScriptCore. JavaScriptCore's Abseil base calls clock_gettime() with
 * CLOCK_THREAD_CPUTIME_ID and CLOCK_MONOTONIC_RAW; this kernel implements
 * neither (CONFIG_POSIX_TIMERS is off, and the stub rejects MONOTONIC_RAW), so
 * Abseil logs RAW: clock_gettime() failed: (22) and calls abort(). That is the
 * intermittent SIGABRT the rig saw before the splash or the first greeter
 * frame.
 *
 * Substituting CLOCK_MONOTONIC keeps the call monotonic and removes the fatal
 * error. Nothing in this flow reads absolute CPU or raw monotonic time. The
 * library is built for GLIBC_2.17 because that is the version Abseil imports.
 */

#define _GNU_SOURCE
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

int clock_gettime(clockid_t clock_id, struct timespec *now)
{
    switch (clock_id) {
    case CLOCK_REALTIME:
#ifdef CLOCK_REALTIME_COARSE
    case CLOCK_REALTIME_COARSE:
#endif
    case CLOCK_MONOTONIC:
        break;
    default:
        clock_id = CLOCK_MONOTONIC;
        break;
    }
    return (int)syscall(SYS_clock_gettime, clock_id, now);
}
