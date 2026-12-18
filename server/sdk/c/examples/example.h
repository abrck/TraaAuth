#ifndef TRAA_EXAMPLE_H
#define TRAA_EXAMPLE_H

#include "traaauth.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static traa_config example_config(void) {
    traa_config cfg=TRAA_CONFIG_INIT(getenv("TRAAUTH_URL"),getenv("TRAAUTH_APP_ID"),
                                     getenv("TRAAUTH_PUBLIC_KEY"));
    return cfg;
}

static int example_login(traa_client *client) {
    char card[132];
    if (!fgets(card,sizeof(card),stdin)) return TRAA_INVALID;
    card[strcspn(card,"\r\n")]=0;
    return traa_login(client,card,"first-login");
}

static int example_finish(traa_client *client, int rc) {
    if (rc) {
        const char *detail=client ? traa_last_error(client) : "";
        fprintf(stderr,"TraaAuth: %d %s\n",rc,*detail ? detail : traa_strerror(rc));
    }
    traa_destroy(client);
    return rc ? 1 : 0;
}
#endif
