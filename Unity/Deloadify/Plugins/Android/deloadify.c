#define _GNU_SOURCE
#include <arpa/inet.h>
#include <fcntl.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

#define LINE_SIZE 1024
#define BLOCK_SIZE 16384

typedef struct {
    char *text;
    int size;
    int used;
} Output;

typedef struct {
    int fd;
    int at;
    int length;
    char data[4096];
} Reader;

typedef struct {
    uintptr_t start;
    uintptr_t end;
    uint64_t offset;
    char access[5];
    const char *path;
} Region;

typedef struct {
    const char *name;
    atomic_int ready;
    atomic_int stop;
} Decoy;

static const char *const root_files[] = {
    "/sbin/su", "/su/bin/su", "/system/bin/su", "/system/xbin/su", "/system_ext/bin/su",
    "/vendor/bin/su", "/product/bin/su", "/odm/bin/su", "/data/local/su", "/data/local/bin/su",
    "/data/local/xbin/su", "/data/local/tmp/su", "/system/app/Superuser.apk", "/sbin/.magisk",
    "/debug_ramdisk/.magisk", "/system/bin/magisk", "/system/xbin/magisk", "/data/adb/magisk",
    "/data/adb/modules", "/data/adb/ksu", "/data/adb/ap", NULL,
};

static const char *const hook_files[] = {
    "frida-agent", "frida-gadget", "libfrida", "libgadget", "liblspd", "libriru", "libzygisk",
    "libxposed", "xposedbridge", "libsubstrate", "libdobby", "libshadowhook", "libsandhook",
    "libwhale", "libmelonloader", "liblemonloader", "libmodloader", "libbeatsaber-hook",
    "libscotland2", NULL,
};

static const char *const hook_threads[] = { "gum-js-loop", "frida-", "linjector", NULL };

static const char *const writable_folders[] = {
    "/data/adb/", "/data/data/", "/data/local/", "/data/user/", "/data/user_de/", "/mnt/",
    "/sdcard/", "/storage/", NULL,
};

static long kernel(long number, long a, long b, long c, long d)
{
#if defined(__aarch64__)
    register long x8 __asm__("x8") = number;
    register long x0 __asm__("x0") = a;
    register long x1 __asm__("x1") = b;
    register long x2 __asm__("x2") = c;
    register long x3 __asm__("x3") = d;
    __asm__ volatile("svc #0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3) : "memory", "cc");
    return x0;
#else
    return syscall(number, a, b, c, d);
#endif
}

static int open_file(const char *path)
{
    return (int)kernel(SYS_openat, AT_FDCWD, (long)path, O_RDONLY | O_CLOEXEC, 0);
}

static void close_file(int fd)
{
    kernel(SYS_close, fd, 0, 0, 0);
}

static char lower(char letter)
{
    return letter >= 'A' && letter <= 'Z' ? (char)(letter + 32) : letter;
}

static int starts(const char *text, const char *prefix)
{
    while (*prefix) {
        if (*text++ != *prefix++) return 0;
    }
    return 1;
}

static int contains(const char *text, const char *part)
{
    for (; *text; text++) {
        int i = 0;
        while (part[i] && lower(text[i]) == lower(part[i])) i++;
        if (!part[i]) return 1;
    }
    return 0;
}

static int contains_any(const char *text, const char *const *parts)
{
    for (; *parts; parts++) {
        if (contains(text, *parts)) return 1;
    }
    return 0;
}

static void add(Output *output, const char *kind, const char *value);

static void check_rules(Output *output, const char *rules, const char *text)
{
    char rule[96];
    while (*rules) {
        int used = 0;
        while (*rules && *rules != '\n') {
            if (used < (int)sizeof(rule) - 1) rule[used++] = *rules;
            rules++;
        }
        if (*rules) rules++;
        rule[used] = 0;
        if (!used) continue;
        if (text ? contains(text, rule)
                 : rule[0] == '/' && kernel(SYS_faccessat, AT_FDCWD, (long)rule, F_OK, 0) == 0) {
            add(output, "rule", rule);
        }
    }
}

static int starts_any(const char *text, const char *const *prefixes)
{
    for (; *prefixes; prefixes++) {
        if (starts(text, *prefixes)) return 1;
    }
    return 0;
}

static void put(Output *output, const char *text, int limit)
{
    for (int i = 0; text[i] && i < limit && output->used < output->size - 1; i++) {
        output->text[output->used++] = text[i];
    }
    output->text[output->used] = 0;
}

static void add(Output *output, const char *kind, const char *value)
{
    int start = output->used;
    put(output, kind, 16);
    put(output, "|", 1);
    put(output, value, 120);
    put(output, "\n", 1);

    const char *entry = output->text + start;
    int length = output->used - start;
    for (int i = 0; i + length <= start; i++) {
        int same = 0;
        while (same < length && output->text[i + same] == entry[same]) same++;
        if (same == length) {
            output->used = start;
            output->text[start] = 0;
            return;
        }
    }
}

static int next_line(Reader *reader, char *line)
{
    int used = 0;
    for (;;) {
        if (reader->at == reader->length) {
            long count = kernel(SYS_read, reader->fd, (long)reader->data, sizeof(reader->data), 0);
            if (count <= 0) break;
            reader->at = 0;
            reader->length = (int)count;
        }
        char letter = reader->data[reader->at++];
        if (letter == '\n') {
            line[used] = 0;
            return 1;
        }
        if (used < LINE_SIZE - 1) line[used++] = letter;
    }
    line[used] = 0;
    return used > 0;
}

static const char *read_hex(const char *text, uint64_t *value)
{
    *value = 0;
    for (;; text++) {
        char letter = lower(*text);
        if (letter >= '0' && letter <= '9') *value = *value * 16 + (uint64_t)(letter - '0');
        else if (letter >= 'a' && letter <= 'f') *value = *value * 16 + (uint64_t)(letter - 'a' + 10);
        else return text;
    }
}

static const char *skip_word(const char *text)
{
    while (*text && *text != ' ') text++;
    while (*text == ' ') text++;
    return text;
}

static int read_region(const char *line, Region *region)
{
    uint64_t start;
    uint64_t end;
    const char *text = read_hex(line, &start);
    if (*text++ != '-') return 0;
    text = read_hex(text, &end);
    if (*text++ != ' ') return 0;
    for (int i = 0; i < 4; i++) {
        if (!text[i]) return 0;
        region->access[i] = text[i];
    }
    region->access[4] = 0;
    text = read_hex(skip_word(text), &region->offset);
    while (*text == ' ') text++;
    region->path = skip_word(skip_word(text));
    region->start = (uintptr_t)start;
    region->end = (uintptr_t)end;
    return 1;
}

static int matches_file(const Region *region)
{
    char block[BLOCK_SIZE];
    int fd = open_file(region->path);
    if (fd < 0) return 0;

    uintptr_t at = region->start;
    uint64_t offset = region->offset;
    int same = 1;
    while (same && at < region->end) {
        size_t want = region->end - at < BLOCK_SIZE ? region->end - at : BLOCK_SIZE;
        long count = kernel(SYS_pread64, fd, (long)block, (long)want, (long)offset);
        if (count < 0) same = 0;
        if (count <= 0) break;
        const volatile unsigned char *memory = (const volatile unsigned char *)at;
        for (long i = 0; i < count; i++) {
            if (memory[i] != (unsigned char)block[i]) {
                same = 0;
                break;
            }
        }
        at += (uintptr_t)count;
        offset += (uint64_t)count;
    }
    close_file(fd);
    return same;
}

int dl_scan(const char *drill, const char *rules, int deep, char *text, int size);

static int find_own_folder(char *folder)
{
    char line[LINE_SIZE];
    Region region;
    Reader reader = { .fd = open_file("/proc/self/maps") };
    if (reader.fd < 0) return 0;

    folder[0] = 0;
    uintptr_t self = (uintptr_t)&dl_scan;
    while (next_line(&reader, line)) {
        if (!read_region(line, &region) || self < region.start || self >= region.end) continue;
        if (region.path[0] != '/') break;
        int last = 0;
        for (int i = 0; region.path[i]; i++) {
            folder[i] = region.path[i];
            if (region.path[i] == '/') last = i + 1;
        }
        folder[last] = 0;
        break;
    }
    close_file(reader.fd);
    return 1;
}

static void check_code(Output *output, const Region *region, const char *folder, int deep)
{
    int own = folder[0] && starts(region->path, folder) && !contains(region->path, "/oat/");
    if (own && region->access[1] == 'w') add(output, "patched", region->path);
    if (!deep || region->access[0] != 'r') return;
    if (!own && !contains(region->path, "/libc.so")) return;
    if (!matches_file(region)) add(output, "patched", region->path);
}

static void check_region(Output *output, const Region *region, const char *folder, const char *drill,
                         const char *rules, int deep)
{
    const char *path = region->path;
    if (drill[0] && contains(path, drill)) {
        add(output, "drill", "map");
        return;
    }
    check_rules(output, rules, path);
    if (contains_any(path, hook_files)) add(output, "hooks", path);
    if (region->access[2] != 'x') return;

    if (!path[0] || (starts(path, "[anon:") && !contains(path, "dalvik") && !contains(path, "jit"))) {
        add(output, "exec", path[0] ? path : "unnamed memory");
    } else if (starts(path, "/memfd:")) {
        if (!contains(path, "jit")) add(output, "libs", path);
    } else if (starts_any(path, writable_folders)) {
        add(output, "libs", path);
    } else if (path[0] == '/') {
        check_code(output, region, folder, deep);
    }
}

static int scan_maps(Output *output, const char *drill, const char *rules, int deep)
{
    char line[LINE_SIZE];
    char folder[LINE_SIZE];
    Region region;
    if (!find_own_folder(folder)) return 0;
    if (!folder[0]) add(output, "patched", "own code is not backed by a file");

    Reader reader = { .fd = open_file("/proc/self/maps") };
    if (reader.fd < 0) return 0;
    while (next_line(&reader, line)) {
        if (read_region(line, &region)) check_region(output, &region, folder, drill, rules, deep);
    }
    close_file(reader.fd);
    return 1;
}

static void check_thread(Output *output, const char *id, const char *drill, const char *rules)
{
    char path[64];
    char name[LINE_SIZE];
    Output target = { .text = path, .size = sizeof(path) };
    put(&target, "/proc/self/task/", 32);
    put(&target, id, 16);
    put(&target, "/comm", 8);

    Reader reader = { .fd = open_file(path) };
    if (reader.fd < 0) return;
    if (next_line(&reader, name)) {
        if (drill[0] && contains(name, drill)) add(output, "drill", "thread");
        else if (contains_any(name, hook_threads)) add(output, "hooks", name);
        check_rules(output, rules, name);
    }
    close_file(reader.fd);
}

static int scan_threads(Output *output, const char *drill, const char *rules)
{
    char data[2048] __attribute__((aligned(8)));
    int fd = open_file("/proc/self/task");
    if (fd < 0) return 0;
    for (;;) {
        long count = kernel(SYS_getdents64, fd, (long)data, sizeof(data), 0);
        if (count <= 0) break;
        for (long at = 0; at < count;) {
            const char *entry = data + at;
            const char *id = entry + 19;
            if (id[0] >= '0' && id[0] <= '9') check_thread(output, id, drill, rules);
            at += *(const unsigned short *)(entry + 16);
        }
    }
    close_file(fd);
    return 1;
}

static int scan_mounts(Output *output)
{
    char line[LINE_SIZE];
    Reader reader = { .fd = open_file("/proc/self/mounts") };
    if (reader.fd < 0) return 0;
    while (next_line(&reader, line)) {
        if (starts(line, "magisk ") || starts(line, "KSU ") || starts(line, "APatch ") ||
            contains(line, "/.magisk")) {
            add(output, "root", line);
        }
    }
    close_file(reader.fd);
    return 1;
}

static int scan_tracer(Output *output)
{
    char line[LINE_SIZE];
    int found = 0;
    Reader reader = { .fd = open_file("/proc/self/status") };
    if (reader.fd < 0) return 0;
    while (!found && next_line(&reader, line)) {
        if (!starts(line, "TracerPid:")) continue;
        found = 1;
        const char *id = line + 10;
        while (*id == ' ' || *id == '\t') id++;
        if (*id != '0') add(output, "traced", id);
    }
    close_file(reader.fd);
    return found;
}

static void scan_root(Output *output)
{
    for (const char *const *path = root_files; *path; path++) {
        if (kernel(SYS_faccessat, AT_FDCWD, (long)*path, F_OK, 0) == 0) add(output, "root", *path);
    }
}

static void scan_port(Output *output)
{
    struct sockaddr_in address = { .sin_family = AF_INET, .sin_port = htons(27042) };
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int fd = (int)kernel(SYS_socket, AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0, 0);
    if (fd < 0) return;
    if (kernel(SYS_connect, fd, (long)&address, sizeof(address), 0) == 0) {
        add(output, "hooks", "port 27042");
    }
    close_file(fd);
}

static void *run_decoy(void *data)
{
    Decoy *decoy = data;
    struct timespec pause = { .tv_nsec = 2000000 };
    prctl(PR_SET_NAME, decoy->name, 0, 0, 0);
    atomic_store(&decoy->ready, 1);
    while (!atomic_load(&decoy->stop)) nanosleep(&pause, NULL);
    return NULL;
}

int dl_scan(const char *drill, const char *rules, int deep, char *text, int size)
{
    if (!drill || !rules || !text || size < 256) return 0;
    Output output = { .text = text, .size = size };
    text[0] = 0;

    Decoy decoy = { .name = drill };
    pthread_t thread;
    int threaded = 0;
    int fd = -1;
    void *page = MAP_FAILED;
    if (drill[0]) {
        fd = (int)kernel(SYS_memfd_create, (long)drill, 1, 0, 0);
        if (fd >= 0 && ftruncate(fd, 4096) == 0) {
            page = mmap(NULL, 4096, PROT_READ, MAP_PRIVATE, fd, 0);
        }
        threaded = pthread_create(&thread, NULL, run_decoy, &decoy) == 0;
        while (threaded && !atomic_load(&decoy.ready)) sched_yield();
    }

    int finished = scan_threads(&output, drill, rules);
    finished &= scan_maps(&output, drill, rules, deep);
    finished &= scan_mounts(&output);
    finished &= scan_tracer(&output);
    scan_root(&output);
    scan_port(&output);
    check_rules(&output, rules, NULL);
    if (getenv("LD_PRELOAD")) add(&output, "hooks", "LD_PRELOAD");

    if (threaded) {
        atomic_store(&decoy.stop, 1);
        pthread_join(thread, NULL);
    }
    if (page != MAP_FAILED) munmap(page, 4096);
    if (fd >= 0) close_file(fd);
    return finished && output.used < size - 1;
}
