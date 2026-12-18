#include <stdio.h>
#include <traaauth.h>
#include <traaauth.h>

/* 在另一个翻译单元中操作同一客户端，检查重复注册。 */
int register_version(traa_client *client, traa_handler_fn fn) {
    return traa_on(client,"version",fn,NULL);
}
