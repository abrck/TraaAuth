#include "example.h"

static const char* app_version(const char* params, void* user) {
    (void)params;
    (void)user;
    return "{\"version\":\"1.2.3\"}";
}

static const char* update(const char* params, void* user) {
    (void)params;
    (void)user;
    fputs("Update notification received.\n", stderr);
    return NULL;
}

int main(void) {
    traa_config cfg= example_config();
    traa_client* client= NULL;
    int rc= traa_create(&cfg, &client);
    if (!rc)
        rc= traa_on(client, "app_version", app_version, NULL);
    if (!rc)
        rc= traa_on(client, "update", update, NULL);
    if (!rc)
        rc= example_login(client);
    if (!rc) {
        puts("Online. Press Enter to log out.");
        fflush(stdout);
        char action[66];
        while (fgets(action, sizeof(action), stdin)) {
            action[strcspn(action, "\r\n")]= 0;
            if (!*action)
                break;
            char* result= NULL;
            rc= traa_call(client, action, NULL, &result);
            if (rc)
                break;
            puts(result);
            fflush(stdout);
            traa_free(result);
        }
        if (!rc)
            rc= traa_authorized(client) ? traa_logout(client) : TRAA_SESSION;
    }
    if (!rc)
        puts("Logged out.");
    return example_finish(client, rc);
}
