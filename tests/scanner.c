#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <unistd.h>

int dl_scan(const char *drill, const char *rules, int deep, char *text, int size);

static char text[8192];
static int failures;

static __attribute__((noinline, aligned(4096))) int target(int value)
{
    return value * 31 + 7;
}

static void *hooked(void *data)
{
    prctl(PR_SET_NAME, "gum-js-loop", 0, 0, 0);
    *(volatile int *)data = 1;
    pause();
    return NULL;
}

static void check(const char *name, int passed)
{
    printf("%s %s\n", passed ? "ok  " : "FAIL", name);
    if (!passed) {
        printf("%s\n", text);
        failures++;
    }
}

int main(void)
{
    const char *drill = "a1b2c3d4e5f6";
    int done = dl_scan(drill, "", 1, text, sizeof(text));
    int found = strstr(text, "drill|map\n") && strstr(text, "drill|thread\n");
    check("scan finishes and finds both decoys", done && found);
    check("clean process has no findings", strlen(text) == strlen("drill|map\ndrill|thread\n"));

    done = dl_scan("", "", 0, text, sizeof(text));
    check("light scan is clean", done && !text[0]);

    void *page = mmap(NULL, 4096, PROT_READ | PROT_EXEC, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    dl_scan("", "", 0, text, sizeof(text));
    check("injected code memory is found", strstr(text, "exec|unnamed memory") != NULL);
    munmap(page, 4096);

    volatile int ready = 0;
    pthread_t thread;
    pthread_create(&thread, NULL, hooked, (void *)&ready);
    while (!ready) usleep(1000);
    dl_scan("", "", 0, text, sizeof(text));
    check("frida thread is found", strstr(text, "hooks|gum-js-loop") != NULL);

    int full = dl_scan("", "nothing-here\ngum-js\n/proc/self/maps\n/no/such/file\nLIBC.SO", 0, text, sizeof(text));
    check("live rules match threads, files and libraries",
          full && strstr(text, "rule|gum-js\n") && strstr(text, "rule|/proc/self/maps\n") &&
              strstr(text, "rule|LIBC.SO\n") && !strstr(text, "nothing") && !strstr(text, "such"));

    long size = sysconf(_SC_PAGESIZE);
    unsigned char *code = (unsigned char *)((uintptr_t)&target & ~(uintptr_t)(size - 1));
    volatile int before = target(1);
    mprotect(code, (size_t)size, PROT_READ | PROT_WRITE | PROT_EXEC);
    ((unsigned char *)(uintptr_t)&target)[8] ^= 1;
    mprotect(code, (size_t)size, PROT_READ | PROT_EXEC);
    dl_scan("", "", 1, text, sizeof(text));
    check("one changed byte of game code is found", before && strstr(text, "patched|") != NULL);

    return failures ? 1 : 0;
}
