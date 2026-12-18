#include "example.h"

static void app_version(traa_request *req) {
    (void)traa_reply(req,"{\"version\":\"1.2.3\"}");
}

int main(void) {
    traa_config cfg=example_config();
    traa_client *client=NULL;
    int rc=traa_create(&cfg,&client);
    if (!rc) rc=TRAA_ON(client,app_version,NULL);
    if (!rc) rc=example_login(client);
    if (!rc) {
        puts("Online. Press Enter to log out.");
        fflush(stdout);
        (void)getchar();
        rc=traa_authorized(client) ? traa_logout(client) : TRAA_SESSION;
    }
    return example_finish(client,rc);
}
