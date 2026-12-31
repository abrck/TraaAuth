/*
 * 推荐的纯在线防破解接入示范：
 * 1. 自动采集高区分度硬件锚点指纹（本地 SHA-256 哈希，配合服务端抗漂移匹配）；
 * 2. 不依赖单点 `if (traa_authorized())` 布尔判断，而是在合法活跃会话内通过
 *    `traa_get_vars` / `traa_call`
 * 按需从服务端拉取受保护参数或执行核心业务动作；
 * 3. 敏感配置用后立即调用 `traa_cleanse` 擦除内存。
 */
#include "example.h"

int main(void) {
    traa_config cfg= example_config();
    int rc= TRAA_OK;
    traa_client* client= traa_create(&cfg, &rc);
    if (!rc) {
        char card[132];
        fputs("Test card (input visible): ", stderr);
        if (!fgets(card, sizeof(card), stdin))
            return example_finish(client, TRAA_INVALID);
        card[strcspn(card, "\r\n")]= 0;
        rc= traa_login(client, &(traa_login_opts){.card= card});
        traa_cleanse(card, sizeof(card));
    }
    if (!rc) {
        char* out= NULL;
        rc= traa_get_vars(client, NULL, &out);
        if (!rc) {
            puts(out);
            traa_cleanse(out, strlen(out));
            traa_free(out);
        }
        if (!rc)
            rc= traa_logout(client);
    }
    return example_finish(client, rc);
}
