#include "example.h"

int main(void) {
    const char* username= getenv("TRAAUTH_USERNAME");
    const char* password= getenv("TRAAUTH_PASSWORD");
    if (!username || !password) {
        fputs("Set TRAAUTH_URL, TRAAUTH_APP_ID, TRAAUTH_PUBLIC_KEY, "
              "TRAAUTH_USERNAME and TRAAUTH_PASSWORD.\n",
              stderr);
        return 1;
    }
    traa_config cfg= example_config();
    int rc= TRAA_OK;
    traa_client* client= traa_create(&cfg, &rc);
    if (!client)
        return example_finish(NULL, rc);

    char* auth_json= NULL;
    rc= traa_authenticate(
        client, &(traa_auth_opts){.username= username, .password= password},
        &auth_json);
    if (rc)
        return example_finish(client, rc);

    char token[256]= {0};
    int tlen= traa_json_str(auth_json, "$.auth_token", token, sizeof(token));
    traa_cleanse(auth_json, strlen(auth_json));
    traa_free(auth_json);
    if (tlen <= 0) {
        traa_cleanse(token, sizeof(token));
        return example_finish(client, TRAA_VERIFY);
    }

    rc= traa_login(client, &(traa_login_opts){
                               .auth_token= token,
                               .device= getenv("TRAAUTH_DEVICE_ID"),
                           });
    traa_cleanse(token, sizeof(token));
    if (rc)
        return example_finish(client, rc);

    printf("logged in, authorized=%d\n", traa_authorized(client) ? 1 : 0);
    rc= traa_logout(client);
    return example_finish(client, rc);
}
