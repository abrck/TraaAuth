#include "example.h"

static const unsigned char attest_share_a[]= {
    0x31, 0x20, 0x3b, 0x30, 0x1e, 0x24, 0x31, 0x25, 0x26, 0x32, 0x21, 0x30};
static const unsigned char attest_share_b[]= {
    0x55, 0x45, 0x56, 0x5f, 0x41, 0x57, 0x54, 0x46, 0x54, 0x57, 0x55, 0x43};

static const char critical_region[]= "traaauth-online-shield-v1";

static int on_attest(const char* nonce, const char* tag, char* proof_out,
                     size_t proof_cap, void* user) {
    (void)tag;
    (void)user;
    if (proof_cap < 65)
        return 0;
    char secret[32], digest[65], message[256];
    int ok=
        traa_unmask_key(attest_share_a, attest_share_b, sizeof(attest_share_a),
                        secret, sizeof(secret)) &&
        traa_hash_region(critical_region, sizeof(critical_region) - 1, digest);
    if (ok) {
        int n= snprintf(message, sizeof(message), "%s:%s", nonce, digest);
        ok= n > 0 && (size_t)n < sizeof(message) &&
            traa_hmac_sha256_hex(secret, strlen(secret), message, (size_t)n,
                                 proof_out);
    }
    traa_cleanse(secret, sizeof(secret));
    traa_cleanse(message, sizeof(message));
    return ok;
}

int main(void) {
    traa_config cfg= example_config();
    cfg.on_attest= on_attest;
    int rc= TRAA_OK;
    traa_client* client= traa_create(&cfg, &rc);
    if (!rc) {
        char card[132];
        fputs("Test card (input visible): ", stderr);
        if (!fgets(card, sizeof(card), stdin))
            return example_finish(client, TRAA_INVALID);
        card[strcspn(card, "\r\n")]= 0;
        rc= traa_login(client, &(traa_login_opts){.card= card});
    }
    if (!rc) {
        char* out= NULL;
        rc= traa_call(client, "vars", "{}", &out);
        if (!rc) {
            puts(out);
            traa_free(out);
        }
        if (!rc)
            rc= traa_logout(client);
    }
    return example_finish(client, rc);
}
