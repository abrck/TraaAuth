#ifndef TRAAAUTH_PLATFORM_H
#define TRAAAUTH_PLATFORM_H

#include <ctype.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifndef TRAA_MALLOC
#define TRAA_MALLOC(sz) malloc(sz)
#endif
#ifndef TRAA_REALLOC
#define TRAA_REALLOC(p, sz) realloc((p), (sz))
#endif
#ifndef TRAA_FREE
#define TRAA_FREE(p) free(p)
#endif

#if defined(_WIN32)
/* clang-format off */
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <bcrypt.h>
#include <process.h>
/* clang-format on */
#if defined(_MSC_VER)
#pragma comment(lib, "ws2_32.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "bcrypt.lib")
#endif
#else
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <TargetConditionals.h>
#endif
#if defined(__linux__) && !defined(__ANDROID__) && defined(__GLIBC__) &&       \
    (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 25))
#define TRAA_DETAIL_HAVE_GETRANDOM 1
#include <sys/random.h>
#endif
#endif

#if defined(_MSC_VER)
#define TRAA_DETAIL_TLS __declspec(thread)
#else
#define TRAA_DETAIL_TLS _Thread_local
#endif

#if defined(_MSC_VER) && defined(__STDC_NO_ATOMICS__)
typedef struct {
    __declspec(align(8)) volatile LONGLONG v;
} traa_detail_a64;
typedef struct {
    __declspec(align(4)) volatile LONG v;
} traa_detail_a32;

static void traa_detail_a64_init(traa_detail_a64* a, long long val) {
    a->v= (LONGLONG)val;
}
static long long traa_detail_a64_load(const traa_detail_a64* a) {
    return (long long)InterlockedCompareExchange64((volatile LONGLONG*)&a->v, 0,
                                                   0);
}
static void traa_detail_a64_store(traa_detail_a64* a, long long val) {
    InterlockedExchange64(&a->v, (LONGLONG)val);
}
static long long traa_detail_a64_xchg(traa_detail_a64* a, long long val) {
    return (long long)InterlockedExchange64(&a->v, (LONGLONG)val);
}
static int traa_detail_a64_cas(traa_detail_a64* a, long long* expected,
                               long long desired) {
    LONGLONG prev= InterlockedCompareExchange64(&a->v, (LONGLONG)desired,
                                                (LONGLONG)*expected);
    if (prev == (LONGLONG)*expected)
        return 1;
    *expected= (long long)prev;
    return 0;
}
static void traa_detail_a32_init(traa_detail_a32* a, int val) {
    a->v= (LONG)val;
}
static int traa_detail_a32_load(const traa_detail_a32* a) {
    return (int)InterlockedCompareExchange((volatile LONG*)&a->v, 0, 0);
}
static void traa_detail_a32_store(traa_detail_a32* a, int val) {
    InterlockedExchange(&a->v, (LONG)val);
}
#else
#include <stdatomic.h>
typedef atomic_llong traa_detail_a64;
typedef atomic_int traa_detail_a32;

#define traa_detail_a64_init(a, v) atomic_init((a), (v))
#define traa_detail_a64_load(a) atomic_load((traa_detail_a64*)(a))
#define traa_detail_a64_store(a, v) atomic_store((a), (v))
#define traa_detail_a64_xchg(a, v) atomic_exchange((a), (v))
#define traa_detail_a64_cas(a, e, d)                                           \
    (atomic_compare_exchange_strong((a), (e), (d)) ? 1 : 0)
#define traa_detail_a32_init(a, v) atomic_init((a), (v))
#define traa_detail_a32_load(a) atomic_load((traa_detail_a32*)(a))
#define traa_detail_a32_store(a, v) atomic_store((a), (v))
#endif

static void traa_detail_strcopy(char* dst, size_t cap, const char* src) {
    if (!dst || !cap)
        return;
    if (!src) {
        dst[0]= '\0';
        return;
    }
    size_t n= strlen(src);
    if (n >= cap)
        n= cap - 1;
    if (n)
        memcpy(dst, src, n);
    dst[n]= '\0';
}

static char* traa_detail_strdup(const char* s) {
    size_t n= strlen(s) + 1;
    char* p= (char*)TRAA_MALLOC(n);
    if (p)
        memcpy(p, s, n);
    return p;
}

static int traa_detail_random_bytes(unsigned char* out, size_t len) {
    if (!out || !len)
        return 1;
#if defined(_WIN32)
    return BCryptGenRandom(NULL, out, (ULONG)len,
                           BCRYPT_USE_SYSTEM_PREFERRED_RNG) == 0;
#elif defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) ||    \
    defined(__NetBSD__) || defined(__DragonFly__) || defined(__ANDROID__)
    arc4random_buf(out, len);
    return 1;
#else
    size_t off= 0;
#if defined(TRAA_DETAIL_HAVE_GETRANDOM)
    while (off < len) {
        ssize_t n= getrandom(out + off, len - off, 0);
        if (n > 0) {
            off+= (size_t)n;
            continue;
        }
        if (n < 0 && errno == EINTR)
            continue;
        break;
    }
    if (off == len)
        return 1;
#endif
    int fd= open("/dev/urandom", O_RDONLY);
    if (fd < 0)
        return 0;
    while (off < len) {
        ssize_t n= read(fd, out + off, len - off);
        if (n > 0) {
            off+= (size_t)n;
            continue;
        }
        if (n < 0 && errno == EINTR)
            continue;
        close(fd);
        return 0;
    }
    close(fd);
    return 1;
#endif
}

static long long traa_detail_now_ms(void) {
#if defined(_WIN32)
    return (long long)GetTickCount64();
#else
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000LL + (long long)(t.tv_nsec / 1000000L);
#endif
}

#if defined(_WIN32)
typedef CRITICAL_SECTION traa_detail_mutex_t;
typedef CONDITION_VARIABLE traa_detail_cond_t;
typedef HANDLE traa_detail_thread_t;
typedef SOCKET traa_detail_sock_t;
typedef int traa_detail_socklen_t;
#define TRAA_DETAIL_INVALID_SOCK INVALID_SOCKET
#define TRAA_DETAIL_THREAD_RET unsigned __stdcall
#define TRAA_DETAIL_THREAD_ZERO 0u
#define traa_detail_mutex_init(m) InitializeCriticalSection(m)
#define traa_detail_mutex_destroy(m) DeleteCriticalSection(m)
#define traa_detail_mutex_lock(m) EnterCriticalSection(m)
#define traa_detail_mutex_unlock(m) LeaveCriticalSection(m)
#define traa_detail_cond_signal(cv) WakeConditionVariable(cv)
#define traa_detail_cond_destroy(cv) ((void)(cv))

static int traa_detail_cond_init(traa_detail_cond_t* cv) {
    InitializeConditionVariable(cv);
    return 1;
}
static int traa_detail_cond_wait_ms(traa_detail_cond_t* cv,
                                    traa_detail_mutex_t* m, long long ms) {
    DWORD w= ms > 0x7fffffffLL ? (DWORD)0x7fffffffU : (DWORD)ms;
    return SleepConditionVariableCS(cv, m, w) ||
           GetLastError() == ERROR_TIMEOUT;
}
static BOOL CALLBACK traa_detail_wsa_cb(PINIT_ONCE o, PVOID p, PVOID* c) {
    (void)o;
    (void)p;
    (void)c;
    WSADATA wsa;
    return WSAStartup(MAKEWORD(2, 2), &wsa) == 0;
}
static int traa_detail_net_init(void) {
    static INIT_ONCE once= INIT_ONCE_STATIC_INIT;
    return InitOnceExecuteOnce(&once, traa_detail_wsa_cb, NULL, NULL) != 0;
}
static int traa_detail_sock_nonblock(traa_detail_sock_t s) {
    u_long mode= 1;
    return ioctlsocket(s, FIONBIO, &mode) == 0;
}
static int traa_detail_sock_wouldblock(void) {
    int e= WSAGetLastError();
    return e == WSAEWOULDBLOCK || e == WSAEINPROGRESS;
}
static void traa_detail_sock_shutdown(traa_detail_sock_t s) {
    if (s != TRAA_DETAIL_INVALID_SOCK)
        shutdown(s, SD_BOTH);
}
static void traa_detail_sock_close(traa_detail_sock_t s) {
    if (s != TRAA_DETAIL_INVALID_SOCK)
        closesocket(s);
}
static int traa_detail_sock_poll(traa_detail_sock_t s, int wr, long long ms) {
    if (ms <= 0)
        return 0;
    WSAPOLLFD ev= {s, (SHORT)(wr ? POLLOUT : POLLIN), 0};
    return WSAPoll(&ev, 1, ms > INT_MAX ? INT_MAX : (int)ms);
}
#else
typedef pthread_mutex_t traa_detail_mutex_t;
typedef pthread_cond_t traa_detail_cond_t;
typedef pthread_t traa_detail_thread_t;
typedef int traa_detail_sock_t;
typedef socklen_t traa_detail_socklen_t;
#define TRAA_DETAIL_INVALID_SOCK (-1)
#define TRAA_DETAIL_THREAD_RET void*
#define TRAA_DETAIL_THREAD_ZERO NULL
#define traa_detail_mutex_init(m) pthread_mutex_init((m), NULL)
#define traa_detail_mutex_destroy(m) pthread_mutex_destroy(m)
#define traa_detail_mutex_lock(m) pthread_mutex_lock(m)
#define traa_detail_mutex_unlock(m) pthread_mutex_unlock(m)
#define traa_detail_cond_signal(cv) pthread_cond_signal(cv)
#define traa_detail_cond_destroy(cv) pthread_cond_destroy(cv)

static int traa_detail_cond_init(traa_detail_cond_t* cv) {
#if defined(__APPLE__)
    return pthread_cond_init(cv, NULL) == 0;
#else
    pthread_condattr_t attr;
    if (pthread_condattr_init(&attr) != 0)
        return 0;
    int ok= pthread_condattr_setclock(&attr, CLOCK_MONOTONIC) == 0 &&
            pthread_cond_init(cv, &attr) == 0;
    pthread_condattr_destroy(&attr);
    return ok;
#endif
}
static int traa_detail_cond_wait_ms(traa_detail_cond_t* cv,
                                    traa_detail_mutex_t* m, long long ms) {
    if (ms > 86400000LL)
        ms= 86400000LL;
#if defined(__APPLE__)
    struct timespec rel= {(time_t)(ms / 1000LL),
                          (long)((ms % 1000LL) * 1000000L)};
    int rc= pthread_cond_timedwait_relative_np(cv, m, &rel);
    return rc == 0 || rc == ETIMEDOUT;
#else
    struct timespec when;
    clock_gettime(CLOCK_MONOTONIC, &when);
    when.tv_nsec+= (long)((ms % 1000LL) * 1000000L);
    when.tv_sec+= (time_t)(ms / 1000LL + when.tv_nsec / 1000000000L);
    when.tv_nsec%= 1000000000L;
    int rc= pthread_cond_timedwait(cv, m, &when);
    return rc == 0 || rc == ETIMEDOUT;
#endif
}
static int traa_detail_net_init(void) { return 1; }
static int traa_detail_sock_nonblock(traa_detail_sock_t s) {
    int f= fcntl(s, F_GETFL, 0);
    return f >= 0 && fcntl(s, F_SETFL, f | O_NONBLOCK) == 0;
}
static int traa_detail_sock_wouldblock(void) {
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINPROGRESS;
}
static void traa_detail_sock_shutdown(traa_detail_sock_t s) {
    if (s != TRAA_DETAIL_INVALID_SOCK)
        shutdown(s, SHUT_RDWR);
}
static void traa_detail_sock_close(traa_detail_sock_t s) {
    if (s != TRAA_DETAIL_INVALID_SOCK)
        close(s);
}
static int traa_detail_sock_poll(traa_detail_sock_t s, int wr, long long ms) {
    if (ms <= 0)
        return 0;
    struct pollfd ev= {s, (short)(wr ? POLLOUT : POLLIN), 0};
    return poll(&ev, 1, ms > INT_MAX ? INT_MAX : (int)ms);
}
#endif

#endif
