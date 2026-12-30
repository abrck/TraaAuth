#include "example.h"

int main(void) {
    traa_config cfg= example_config();
    int rc= TRAA_OK;
    traa_client* client= traa_create(&cfg, &rc);
    if (!rc)
        rc= example_login(client);
    if (rc)
        return example_finish(client, rc);

    puts("Online. Enter a task per line, or an empty line to log out.");
    fflush(stdout);
    char task[256];
    while (fgets(task, sizeof(task), stdin) && task[0] != '\n' &&
           task[0] != '\r') {
        if (!traa_authorized(client))
            return example_finish(client, TRAA_SESSION);
        puts("Task processed.");
        fflush(stdout);
    }
    return example_finish(client, traa_authorized(client) ? traa_logout(client)
                                                          : TRAA_SESSION);
}
