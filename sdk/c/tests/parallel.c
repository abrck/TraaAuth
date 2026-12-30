#define _POSIX_C_SOURCE 200809L
#include "../examples/example.h"

enum { THREADS= 8, ROUNDS= 16 };
static pthread_barrier_t barrier;
static traa_client* client;

static void fail(const char* where, int id, int round, int rc,
                 const char* detail) {
    fprintf(stderr, "%s: thread %d round %d rc %d last_error \"%s\"\n", where,
            id, round, rc, detail ? detail : "");
}

static const char* version(const char* params, void* user) {
    (void)params;
    return (const char*)user;
}

static void* worker(void* arg) {
    int id= *(int*)arg;
    for (int n= 0; n < ROUNDS; n++) {
        char value[24], input[64], expected[48], *out= NULL;
        snprintf(value, sizeof(value), "thread%d_round%d", id, n);
        snprintf(input, sizeof(input), "{\"value\":\"%s\",\"deny\":%d}", value,
                 id % 2);
        snprintf(expected, sizeof(expected), "{\"value\":\"%s\"}", value);
        pthread_barrier_wait(&barrier);
        int rc= traa_call(client, "echo", input, &out);
        pthread_barrier_wait(&barrier);
        if (id % 2) {
            if (rc != 403 || out || strcmp(traa_last_error(client), value)) {
                fail("403 mismatch", id, n, rc, traa_last_error(client));
                exit(1);
            }
        } else if (rc || !out || strcmp(out, expected) ||
                   *traa_last_error(client)) {
            fail("echo mismatch", id, n, rc, traa_last_error(client));
            exit(1);
        }
        traa_free(out);
    }
    return NULL;
}

int main(void) {
    traa_config cfg= example_config();
    int ids[THREADS], err= 0;
    pthread_t threads[THREADS];
    client= traa_create(&cfg, &err);
    if (!client || traa_on(client, "app_version", version, NULL) ||
        example_login(client) ||
        traa_on(client, "app_version", version,
                (void*)"{\"version\":\"new\"}")) {
        fprintf(stderr, "setup failed: %s\n", traa_last_error(client));
        return 1;
    }
    puts("Ready");
    fflush(stdout);
    if (getchar() != '\n' || pthread_barrier_init(&barrier, NULL, THREADS))
        return 1;
    for (int i= 0; i < THREADS; i++) {
        ids[i]= i;
        if (pthread_create(&threads[i], NULL, worker, &ids[i]))
            return 1;
    }
    for (int i= 0; i < THREADS; i++)
        pthread_join(threads[i], NULL);
    pthread_barrier_destroy(&barrier);
    unsigned remaining= 1;
    int rc= traa_unbind(client, &remaining);
    if (rc || remaining || traa_authorized(client)) {
        fprintf(stderr, "unbind check: rc %d remaining %u authorized %d\n", rc,
                remaining, traa_authorized(client));
        return 1;
    }
    return example_finish(client, rc);
}
