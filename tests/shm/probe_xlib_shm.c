#include <X11/Xlib.h>
#include <X11/extensions/XShm.h>
#include <X11/Xutil.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <unistd.h>

#define W 600
#define H 200
#define LEN (W * H * 4)

static unsigned long long hash(const char *data, int stride)
{
    unsigned long long h = 1469598103934665603ULL;
    for (int y = 0; y < H; y++)
        for (int x = 0; x < stride; x++) {
            h ^= (unsigned char)data[y * stride + x];
            h *= 1099511628211ULL;
        }
    return h;
}

int main(int argc, char **argv)
{
    int steps = argc > 1 ? atoi(argv[1]) : 4;
    Display *dpy = XOpenDisplay(NULL);
    if (!dpy) return 1;
    Window root = DefaultRootWindow(dpy);
    printf("shm=%d sizeof(img)=%zu sizeof(seg)=%zu\n", XShmQueryExtension(dpy),
           sizeof(XImage), sizeof(XShmSegmentInfo));
    XShmSegmentInfo seg;
    memset(&seg, 0, sizeof(seg));
    XImage *image = XShmCreateImage(dpy, DefaultVisual(dpy, DefaultScreen(dpy)), 24, ZPixmap,
                                    NULL, &seg, W, H);
    printf("obdata==&seg %d data=%p shmaddr=%p\n", image->obdata == (XPointer)&seg,
           (void *)image->data, seg.shmaddr);
    seg.shmid = shmget(IPC_PRIVATE, LEN, IPC_CREAT | 0600);
    seg.shmaddr = shmat(seg.shmid, NULL, 0);
    image->data = seg.shmaddr;
    seg.readOnly = False;
    if (!XShmAttach(dpy, &seg)) return 2;
    XSync(dpy, False);
    printf("shmseg=0x%x shmid=%d addr=%p\n", seg.shmseg, seg.shmid, seg.shmaddr);
    for (int step = 0; step < steps; step++) {
        Bool ok = XShmGetImage(dpy, root, image, 0, 0, AllPlanes);
        printf("%d ok=%d hash=%016llx\n", step, ok, hash(image->data, image->bytes_per_line));
        fflush(stdout);
        usleep(350000);
    }
    XShmDetach(dpy, &seg);
    XSync(dpy, False);
    XDestroyImage(image);
    shmdt(seg.shmaddr);
    shmctl(seg.shmid, IPC_RMID, NULL);
    return 0;
}
