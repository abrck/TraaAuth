#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    const char* url= getenv("TRAA_URL");
    const char* app_id= getenv("TRAA_APP_ID");
    const char* pin= getenv("TRAA_PUBLIC_KEY");
    const char* username= getenv("TRAA_USERNAME");
    const char* password= getenv("TRAA_PASSWORD");
    if (!url || !app_id || !pin || !username || !password) {
        fprintf(stderr,
                "Set TRAA_URL, TRAA_APP_ID, TRAA_PUBLIC_KEY, TRAA_USERNAME, "
                "TRAA_PASSWORD\n");
        return 1;
    }
    int rc= TRAA_OK;
    traa_client* client= traa_create(
        &(traa_config){.url= url, .app_id= app_id, .public_key= pin}, &rc);
    if (!client) {
        fprintf(stderr, "create failed: %s\n", traa_strerror(rc));
        return 1;
    }

    char* auth_json= NULL;
    rc= traa_authenticate(
        client, &(traa_auth_opts){.username= username, .password= password},
        &auth_json);
    if (rc) {
        fprintf(stderr, "authenticate failed (%d): %s\n", rc,
                traa_last_error(client));
        traa_destroy(client);
        return 1;
    }
    char token[256]= {0};
    traa_json_str(auth_json, "$.auth_token", token, sizeof(token));
    printf("authenticate ok, token=%s\n", token);
    traa_free(auth_json);

    rc= traa_login(
        client, &(traa_login_opts){.username= username, .password= password});
    if (rc) {
        fprintf(stderr, "login failed (%d): %s\n", rc, traa_last_error(client));
        traa_destroy(client);
        return 1;
    }
    printf("logged in, authorized=%d\n", traa_authorized(client) ? 1 : 0);
    traa_logout(client);
    traa_destroy(client);
    return 0;
}
