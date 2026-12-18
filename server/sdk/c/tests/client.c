#include "traaauth.h"
#include <stdio.h>
#include <string.h>

#define CHECK(v) do { if (!(v)) { fprintf(stderr,"failed at line %d\n",__LINE__); return 1; } } while (0)
int register_version(traa_client *client, traa_handler_fn fn);

static void version(traa_request *r) { (void)r; }
int main(void) {
    traa_config cfg=TRAA_CONFIG_INIT("https://example.test","00000000-0000-0000-0000-000000000000",
                                     "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
    CHECK(!cfg.on_stop && !cfg.user && !cfg.on_update);
    CHECK(*traa_strerror(TRAA_OK) && *traa_strerror(403) && *traa_strerror(-99));
    CHECK(!strcmp(traa_last_error(NULL),traa_strerror(TRAA_INVALID)));
    traa_client *c=NULL;
    CHECK(traa_create(&cfg,&c)==0 && !traa_authorized(c));
    CHECK(!*traa_last_error(c));
    int count=0;
    CHECK(TRAA_ON(c,version,(count++,NULL))==0 && count==1);
    CHECK(register_version(c,version)==TRAA_INVALID);
    CHECK(!strcmp(traa_last_error(c),traa_strerror(TRAA_INVALID)));
    CHECK(traa_on(c,"app_version",version,NULL)==0 && !*traa_last_error(c));
    char *out=NULL;
    CHECK(traa_call(c,"test","{}",&out)==TRAA_SESSION && !out);
    CHECK(!traa_authorized(c) && !strcmp(traa_last_error(c),traa_strerror(TRAA_SESSION)));
    CHECK(traa_call(c,"test","{\"session\":null}",&out)==TRAA_INVALID);
    CHECK(traa_call(c,"confirm",NULL,&out)==TRAA_INVALID);
    CHECK(traa_call(c,"test","[]",&out)==TRAA_INVALID);
    CHECK(!strcmp(traa_last_error(c),traa_strerror(TRAA_INVALID)));
    CHECK(traa_logout(c)==0 && !*traa_last_error(c));
    traa_destroy(c);
    cfg.public_key="invalid";
    CHECK(traa_create(&cfg,&c)==TRAA_INVALID && !c);
    puts("C11 lifecycle, reserved actions, pin and input checks OK");
    return 0;
}
