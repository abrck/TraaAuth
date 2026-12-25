/* POSIX 功能宏需在任何系统头文件之前定义。 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <traaauth.h>

/* 在另一个翻译单元中操作同一客户端，检查同名替换与错误信息。 */
int register_version(traa_client* client, traa_handler_fn fn) {
    return traa_on(client, "version", fn, NULL);
}
