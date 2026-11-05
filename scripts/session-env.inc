# dominux-session-env: begin
# The native shim links WebKitGTK/JavaScriptCore, and the server initialises
# them at dlopen even though it never opens a popup. JavaScriptCore's Abseil
# calls clock_gettime() with CPU/MONOTONIC_RAW clock ids; this kernel is built
# without CONFIG_POSIX_TIMERS, so those calls return EINVAL and Abseil aborts
# the process. libclockfix substitutes CLOCK_MONOTONIC (scripts/clockfix.c).
export LD_PRELOAD=/usr/lib/dominux/libclockfix.so
export JSC_useJIT=0
export JSC_useDFGJIT=0
export JSC_useBaselineJIT=0
export WEBKIT_DISABLE_COMPOSITING_MODE=1
export WEBKIT_DISABLE_DMABUF_RENDERER=1
# dominux-session-env: end
