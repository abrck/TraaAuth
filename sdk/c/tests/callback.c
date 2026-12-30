#include <stdio.h>
#include <traaauth.h>

int register_version(traa_client* client, traa_handler_fn fn) {
    return traa_on(client, "version", fn, NULL);
}
