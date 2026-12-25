/* fd-cycle — open/use/close N X clients to exercise server fd lifetime. */

#define _POSIX_C_SOURCE 200809L

#include <stdio.h>
#include <stdlib.h>
#include <X11/Xlib.h>

int main(int argc, char **argv)
{
    int cycles = argc > 1 ? atoi(argv[1]) : 200;
    if (cycles < 1) cycles = 1;
    for (int index = 0; index < cycles; index++) {
        Display *dpy = XOpenDisplay(NULL);
        if (dpy == NULL) {
            fprintf(stderr, "fd-cycle: cannot open DISPLAY at cycle %d\n", index);
            return 2;
        }
        Window root = DefaultRootWindow(dpy);
        Window window = XCreateSimpleWindow(dpy, root, 0, 0, 32, 32, 0, 0, 0);
        XMapWindow(dpy, window);
        XUnmapWindow(dpy, window);
        XDestroyWindow(dpy, window);
        XSync(dpy, False);
        XCloseDisplay(dpy);
    }
    printf("FD-CYCLE ok cycles=%d\n", cycles);
    return 0;
}
