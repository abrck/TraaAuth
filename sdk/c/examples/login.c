#include "example.h"

int main(void) {
    traa_config cfg= example_config();
    int rc= TRAA_OK;
    traa_client* client= traa_create(&cfg, &rc);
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
