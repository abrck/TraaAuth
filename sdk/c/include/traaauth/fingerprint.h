#ifndef TRAAAUTH_FINGERPRINT_H
#define TRAAAUTH_FINGERPRINT_H

#if defined(__APPLE__)
#include <sys/sysctl.h>
#if !defined(TARGET_OS_IPHONE) || !TARGET_OS_IPHONE
#include <uuid/uuid.h>
#endif
#elif defined(__ANDROID__)
#include <sys/system_properties.h>
#elif defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__) ||   \
    defined(__DragonFly__)
#include <sys/sysctl.h>
#elif !defined(_WIN32)
#include <sys/utsname.h>
#endif

static int traa_detail_hash_factor(const char* raw, char out[65]) {
    if (!raw)
        return 0;
    while (*raw && isspace((unsigned char)*raw))
        raw++;
    size_t len= strlen(raw);
    while (len && isspace((unsigned char)raw[len - 1]))
        len--;
    if (!len)
        return 0;
    static const char* bad[]= {
        "none",          "default string",       "to be filled by o.e.m.",
        "not specified", "system serial number", "00000000",
        "unknown"};
    char lower[128];
    if (len < sizeof(lower)) {
        for (size_t i= 0; i < len; i++)
            lower[i]= (char)tolower((unsigned char)raw[i]);
        lower[len]= '\0';
        for (size_t i= 0; i < sizeof(bad) / sizeof(*bad); i++)
            if (!strcmp(lower, bad[i]))
                return 0;
    }
    return traa_hash_region(raw, len, out);
}

#if defined(_WIN32)
#define TRAA_DETAIL_SMBIOS_SIG 0x52534D42u

static const char* traa_detail_smbios_str(const unsigned char* base,
                                          const unsigned char* end,
                                          unsigned char idx) {
    if (!idx || base >= end)
        return NULL;
    const unsigned char* p= base;
    for (unsigned char cur= 1; cur < idx && p < end; cur++) {
        while (p < end && *p)
            p++;
        if (p >= end || ++p >= end || !*p)
            return NULL;
    }
    return (p < end && *p) ? (const char*)p : NULL;
}

static void traa_detail_win_smbios(char out_board[65]) {
    UINT need= GetSystemFirmwareTable(TRAA_DETAIL_SMBIOS_SIG, 0, NULL, 0);
    if (need < 16 || need > 262144)
        return;
    unsigned char* buf= (unsigned char*)TRAA_MALLOC(need);
    if (!buf)
        return;
    UINT got= GetSystemFirmwareTable(TRAA_DETAIL_SMBIOS_SIG, 0, buf, need);
    if (got >= 16) {
        size_t tlen= (size_t)buf[4] | ((size_t)buf[5] << 8) |
                     ((size_t)buf[6] << 16) | ((size_t)buf[7] << 24);
        if (8 + tlen > got)
            tlen= got - 8;
        const unsigned char *p= buf + 8, *end= p + tlen;
        char uuid[64]= {0}, serial[128]= {0};
        while (p + 4 <= end) {
            unsigned char type= p[0], slen= p[1];
            if (slen < 4 || p + slen > end)
                break;
            const unsigned char *strs= p + slen, *next= strs;
            while (next + 1 < end && !(next[0] == 0 && next[1] == 0))
                next++;
            const unsigned char* send= (next + 1 < end) ? next + 1 : end;
            if (type == 1 && slen >= 0x19) {
                const unsigned char* u= p + 8;
                int z= 1, f= 1;
                for (int i= 0; i < 16; i++) {
                    z&= (u[i] == 0x00);
                    f&= (u[i] == 0xff);
                }
                if (!z && !f) {
                    snprintf(uuid, sizeof(uuid),
                             "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-"
                             "%02x%02x%02x%02x%02x%02x",
                             u[3], u[2], u[1], u[0], u[5], u[4], u[7], u[6],
                             u[8], u[9], u[10], u[11], u[12], u[13], u[14],
                             u[15]);
                }
            } else if (type == 2 && slen >= 8) {
                const char* s= traa_detail_smbios_str(strs, send, p[7]);
                if (s && *s && !serial[0])
                    traa_detail_strcopy(serial, sizeof(serial), s);
            }
            if (type == 127 || next + 2 > end)
                break;
            p= next + 2;
        }
        char comb[256]= {0};
        if (uuid[0] && serial[0])
            snprintf(comb, sizeof(comb), "%s|%s", uuid, serial);
        else if (uuid[0])
            traa_detail_strcopy(comb, sizeof(comb), uuid);
        else if (serial[0])
            traa_detail_strcopy(comb, sizeof(comb), serial);
        if (comb[0])
            traa_detail_hash_factor(comb, out_board);
        crypto_wipe(comb, sizeof(comb));
    }
    crypto_wipe(buf, need);
    TRAA_FREE(buf);
}

static int traa_detail_win_reg_str(const char* subkey, const char* name,
                                   char* buf, size_t cap) {
    HKEY key= NULL;
    if (RegOpenKeyExA(HKEY_LOCAL_MACHINE, subkey, 0, KEY_READ | KEY_WOW64_64KEY,
                      &key) != ERROR_SUCCESS)
        return 0;
    DWORD type= 0, sz= (DWORD)(cap - 1);
    int ok= RegQueryValueExA(key, name, NULL, &type, (LPBYTE)buf, &sz) ==
                ERROR_SUCCESS &&
            type == REG_SZ && sz > 1;
    RegCloseKey(key);
    if (ok)
        buf[sz]= '\0';
    return ok;
}
#elif !defined(__APPLE__) && !defined(__ANDROID__)
static int traa_detail_read_line(const char* path, char* buf, size_t cap) {
    FILE* fp= fopen(path, "r");
    if (!fp)
        return 0;
    int ok= fgets(buf, (int)cap, fp) != NULL;
    fclose(fp);
    if (!ok)
        return 0;
    buf[strcspn(buf, "\r\n")]= '\0';
    return buf[0] != '\0';
}
#endif

#if defined(__APPLE__) || defined(__FreeBSD__) || defined(__OpenBSD__) ||      \
    defined(__NetBSD__) || defined(__DragonFly__)
static int traa_detail_sysctl_factor(const char* name, char out[65]) {
    char raw[512];
    size_t len= sizeof(raw) - 1;
    if (sysctlbyname(name, raw, &len, NULL, 0) != 0 || len == 0)
        return 0;
    raw[len]= '\0';
    int ok= traa_detail_hash_factor(raw, out);
    crypto_wipe(raw, sizeof(raw));
    return ok;
}
#endif

TRAA_API int traa_collect_device_profile(traa_device_profile* out,
                                         const char* host_id) {
    if (!out)
        return 0;
    memset(out, 0, sizeof(*out));
#if !defined(__APPLE__) && !defined(__ANDROID__)
    char raw[512];
#endif

#if defined(_WIN32)
    if (traa_detail_win_reg_str("SOFTWARE\\Microsoft\\Cryptography",
                                "MachineGuid", raw, sizeof(raw)))
        traa_detail_hash_factor(raw, out->machine_guid);
    traa_detail_win_smbios(out->board);
    if (traa_detail_win_reg_str(
            "HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
            "ProcessorNameString", raw, sizeof(raw)))
        traa_detail_hash_factor(raw, out->cpu);
    char root[4]= "C:\\", windir[MAX_PATH]= {0};
    if (GetWindowsDirectoryA(windir, (UINT)sizeof(windir)) >= 3 &&
        windir[1] == ':')
        root[0]= windir[0];
    DWORD vol= 0;
    if (GetVolumeInformationA(root, NULL, 0, &vol, NULL, NULL, NULL, 0) &&
        vol) {
        snprintf(raw, sizeof(raw), "vol:%08lx", (unsigned long)vol);
        traa_detail_hash_factor(raw, out->disk);
    }
    HKEY tkey= NULL;
    if (RegOpenKeyExA(HKEY_LOCAL_MACHINE,
                      "SYSTEM\\CurrentControlSet\\Services\\TPM\\WMI", 0,
                      KEY_READ | KEY_WOW64_64KEY, &tkey) == ERROR_SUCCESS) {
        DWORD type= 0, sz= (DWORD)(sizeof(raw) - 1);
        if (RegQueryValueExA(tkey, "WindowsAIKHash", NULL, &type, (LPBYTE)raw,
                             &sz) == ERROR_SUCCESS &&
            sz > 0) {
            if (type == REG_SZ) {
                raw[sz]= '\0';
                traa_detail_hash_factor(raw, out->tpm);
            } else if (type == REG_BINARY) {
                traa_hash_region(raw, (size_t)sz, out->tpm);
            }
        }
        RegCloseKey(tkey);
    }
#elif defined(__APPLE__)
#if !defined(TARGET_OS_IPHONE) || !TARGET_OS_IPHONE
    uuid_t host_uuid;
    struct timespec ts= {1, 0};
    if (gethostuuid(host_uuid, &ts) == 0) {
        traa_hash_region(host_uuid, sizeof(host_uuid), out->machine_guid);
        crypto_wipe(host_uuid, sizeof(host_uuid));
    }
#endif
    if (!traa_detail_sysctl_factor("machdep.cpu.brand_string", out->cpu))
        traa_detail_sysctl_factor("hw.machine", out->cpu);
#elif defined(__ANDROID__)
    char prop[PROP_VALUE_MAX + 1];
    if (__system_property_get("ro.hardware", prop) > 0)
        traa_detail_hash_factor(prop, out->cpu);
    crypto_wipe(prop, sizeof(prop));
#elif defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__) ||   \
    defined(__DragonFly__)
    if (!traa_detail_sysctl_factor("kern.hostuuid", out->machine_guid) &&
        traa_detail_read_line("/etc/hostid", raw, sizeof(raw)))
        traa_detail_hash_factor(raw, out->machine_guid);
    traa_detail_sysctl_factor("hw.model", out->cpu);
#else
    if (traa_detail_read_line("/etc/machine-id", raw, sizeof(raw)) ||
        traa_detail_read_line("/var/lib/dbus/machine-id", raw, sizeof(raw)))
        traa_detail_hash_factor(raw, out->machine_guid);
    if (traa_detail_read_line("/sys/class/dmi/id/board_serial", raw,
                              sizeof(raw)) ||
        traa_detail_read_line("/sys/class/dmi/id/product_uuid", raw,
                              sizeof(raw)))
        traa_detail_hash_factor(raw, out->board);
    FILE* fp= fopen("/proc/cpuinfo", "r");
    if (fp) {
        char line[512];
        while (fgets(line, (int)sizeof(line), fp)) {
            if (!strncmp(line, "model name", 10) ||
                !strncmp(line, "Hardware", 8) ||
                !strncmp(line, "Processor", 9)) {
                char* col= strchr(line, ':');
                if (col && traa_detail_hash_factor(col + 1, out->cpu))
                    break;
            }
        }
        fclose(fp);
    }
    static const char* disks[]= {"/sys/block/nvme0n1/serial",
                                 "/sys/block/sda/device/serial",
                                 "/sys/block/vda/serial"};
    for (size_t i= 0; i < sizeof(disks) / sizeof(*disks); i++)
        if (traa_detail_read_line(disks[i], raw, sizeof(raw)) &&
            traa_detail_hash_factor(raw, out->disk))
            break;
    if (!out->cpu[0]) {
        struct utsname u;
        if (uname(&u) == 0 && u.machine[0]) {
            snprintf(raw, sizeof(raw), "%s|%s", u.sysname, u.machine);
            traa_detail_hash_factor(raw, out->cpu);
        }
    }
#endif

    if (host_id && *host_id) {
        if (!traa_detail_hash_factor(host_id, out->machine_guid)) {
#if !defined(__APPLE__) && !defined(__ANDROID__)
            crypto_wipe(raw, sizeof(raw));
#endif
            return 0;
        }
    }

    char comb[400];
    int n= snprintf(comb, sizeof(comb), "v1:%s|%s|%s|%s|%s", out->machine_guid,
                    out->board, out->cpu, out->disk, out->tpm);
    if (n <= 7) {
        char host[128]= {0};
#if defined(_WIN32)
        DWORD hlen= (DWORD)sizeof(host);
        if (!GetComputerNameA(host, &hlen))
            traa_detail_strcopy(host, sizeof(host), "unknown");
#else
        if (gethostname(host, sizeof(host) - 1) != 0 || !host[0])
            traa_detail_strcopy(host, sizeof(host), "unknown");
#endif
        n= snprintf(comb, sizeof(comb), "v1:host:%s", host);
    }
    int ok= n > 0 && traa_hash_region(comb, (size_t)n, out->device_id);
#if !defined(__APPLE__) && !defined(__ANDROID__)
    crypto_wipe(raw, sizeof(raw));
#endif
    crypto_wipe(comb, sizeof(comb));
    return ok;
}

#endif
