#ifndef TRAA_EXAMPLE_H
#define TRAA_EXAMPLE_H

#define TRAAAUTH_IMPLEMENTATION
#include "traaauth.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <io.h>
#else
#include <unistd.h>
#endif

static inline traa_config example_config(void) {
    traa_config cfg= {
        .url= getenv("TRAAUTH_URL"),
        .app_id= getenv("TRAAUTH_APP_ID"),
        .public_key= getenv("TRAAUTH_PUBLIC_KEY"),
    };
    return cfg;
}

static inline int example_login(traa_client* client) {
    const char* device= getenv("TRAAUTH_DEVICE_ID");
    if (!device || strlen(device) > 128 || !device[strspn(device, " \t\r\n")]) {
        fputs("Set TRAAUTH_DEVICE_ID to a stable ID for this device (1-128 "
              "bytes).\n",
              stderr);
        return TRAA_INVALID;
    }
#ifdef _WIN32
    if (_isatty(_fileno(stdin)))
#else
    if (isatty(STDIN_FILENO))
#endif
        fputs("Test card (input visible): ", stderr);
    char card[132];
    if (!fgets(card, sizeof(card), stdin))
        return TRAA_INVALID;
    card[strcspn(card, "\r\n")]= 0;
    if (strlen(card) > 128)
        return TRAA_INVALID;
    return traa_login(client, &(traa_login_opts){
                                  .card= card,
                                  .device= device,
                              });
}

static inline int example_finish(traa_client* client, int rc) {
    if (rc == TRAA_INVALID && !client) {
        fputs("Check TRAAUTH_URL (http://host:port), TRAAUTH_APP_ID and "
              "TRAAUTH_PUBLIC_KEY.\n",
              stderr);
    } else if (rc) {
        const char* detail= client ? traa_last_error(client) : "";
        fprintf(stderr, "TraaAuth: %d %s\n", rc,
                *detail ? detail : traa_strerror(rc));
    }
    traa_destroy(client);
    return rc ? 1 : 0;
}

#endif
