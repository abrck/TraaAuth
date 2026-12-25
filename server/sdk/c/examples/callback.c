#include "example.h"

static void on_stop(void* user, int reason) {
    (void)user;
    if (reason)
        fprintf(stderr, "Stopped: %s\n", traa_strerror(reason));
}

static const char* version(const char* params, void* user) {
    (void)params;
    return (const char*)user;
}

int main(void) {
    char info[]= "{\"version\":\"1.2.3\"}";
    traa_config cfg= example_config();
    cfg.on_stop= on_stop;
    traa_client* client= NULL;
    int rc= traa_create(&cfg, &client);
    if (!rc)
        rc= traa_on(client, "app_version", version, info);
    if (!rc)
        rc= example_login(client);
    if (!rc) {
        puts("Online. Call app_version, then press Enter to log out.");
        fflush(stdout);
        (void)getchar();
        rc= traa_authorized(client) ? traa_logout(client) : TRAA_SESSION;
    }
    return example_finish(client, rc);
}
