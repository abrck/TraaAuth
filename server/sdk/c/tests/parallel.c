/* 由 server/tests/sdk-c.lua 在临时空库中运行；update 的版本/URL 与发卡
 * unbinds=1 与其夹具保持一致。 */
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

static const char* update(const char* params, void* user) {
    json_object* obj= json_tokener_parse(params);
    const char* version=
        json_object_get_string(json_object_object_get(obj, "version"));
    const char* url= json_object_get_string(json_object_object_get(obj, "url"));
    if (version && url && !strcmp(version, "2.0") &&
        !strcmp(url, "https://example.test/update"))
        (*(int*)user)++;
    json_object_put(obj);
    return NULL;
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
        /* 所有请求返回后再读错误，任何共享的错误槽都会覆盖其他线程的结果。 */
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
    int updates= 0, ids[THREADS];
    pthread_t threads[THREADS];
    if (traa_create(&cfg, &client) ||
        traa_on(client, "update", update, &updates) ||
        traa_on(client, "app_version", version, NULL) ||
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
    if (rc || remaining || traa_authorized(client) || updates != 1) {
        fprintf(stderr,
                "unbind check: rc %d remaining %u authorized %d updates %d\n",
                rc, remaining, traa_authorized(client), updates);
        return 1;
    }
    return example_finish(client, rc);
}
