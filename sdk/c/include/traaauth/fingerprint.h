#ifndef TRAAAUTH_FINGERPRINT_H
#define TRAAAUTH_FINGERPRINT_H

#if defined(_WIN32)
#if defined(_MSC_VER)
#include <intrin.h>
#elif defined(__x86_64__) || defined(__i386__)
#include <cpuid.h>
#endif
#elif defined(__APPLE__)
#include <sys/sysctl.h>
#if !defined(TARGET_OS_IPHONE) || !TARGET_OS_IPHONE
#include <uuid/uuid.h>
#endif
#elif defined(__ANDROID__)
#include <sys/system_properties.h>
#elif defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__) ||   \
    defined(__DragonFly__)
#include <sys/sysctl.h>
#else
#include <sys/utsname.h>
#endif

static int traa_contains_ci(const char* hay, const char* needle) {
    if (!hay || !needle || !*needle)
        return 0;
    size_t nlen= strlen(needle);
    for (const char* p= hay; *p; p++) {
        size_t i= 0;
        while (i < nlen && p[i] &&
               tolower((unsigned char)p[i]) ==
                   tolower((unsigned char)needle[i]))
            i++;
        if (i == nlen)
            return 1;
    }
    return 0;
}

static int traa_is_vm_vendor(const char* s) {
    static const char* v[]= {"vmware",   "virtualbox", "vbox",    "qemu",
                             "kvm",      "xen",        "bochs",   "parallels",
                             "hyper-v",  "virtual",    "innotek", "openhvm",
                             "goldfish", "ranchu"};
    if (!s || !*s)
        return 0;
    for (size_t i= 0; i < sizeof(v) / sizeof(*v); i++)
        if (traa_contains_ci(s, v[i]))
            return 1;
    return 0;
}

static int traa_hash_factor(const char* raw, char out[65]) {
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
#define TRAA_SMBIOS_SIG 0x52534D42u

static const char* traa_smbios_str(const unsigned char* base,
                                   const unsigned char* end,
                                   unsigned char idx) {
    if (!idx || base >= end)
        return NULL;
    const unsigned char* p= base;
    for (unsigned char cur= 1; cur < idx && p < end; cur++) {
        while (p < end && *p)
            p++;
        if (p >= end || !*p) {
            if (++p >= end || !*p)
                return NULL;
        }
    }
    return (p < end && *p) ? (const char*)p : NULL;
}

static void traa_win_smbios(char out_board[65], int* out_vm) {
    UINT need= GetSystemFirmwareTable(TRAA_SMBIOS_SIG, 0, NULL, 0);
    if (need < 16 || need > 262144)
        return;
    unsigned char* buf= (unsigned char*)TRAA_MALLOC(need);
    if (!buf)
        return;
    UINT got= GetSystemFirmwareTable(TRAA_SMBIOS_SIG, 0, buf, need);
    if (got >= 16) {
        size_t tlen= (size_t)buf[4] | ((size_t)buf[5] << 8) |
                     ((size_t)buf[6] << 16) | ((size_t)buf[7] << 24);
        if (8 + tlen > got)
            tlen= got - 8;
        const unsigned char *p= buf + 8, *end= p + tlen;
        char uuid[64]= {0}, ser[128]= {0};
        while (p + 4 <= end) {
            unsigned char type= p[0], slen= p[1];
            if (slen < 4 || p + slen > end)
                break;
            const unsigned char *strs= p + slen, *next= strs;
            while (next + 1 < end && !(next[0] == 0 && next[1] == 0))
                next++;
            const unsigned char* send= (next + 1 < end) ? next + 1 : end;
            if (type == 1 && slen >= 0x19) {
                if (traa_is_vm_vendor(traa_smbios_str(strs, send, p[4])) ||
                    traa_is_vm_vendor(traa_smbios_str(strs, send, p[5])))
                    *out_vm= 1;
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
                if (traa_is_vm_vendor(traa_smbios_str(strs, send, p[4])) ||
                    traa_is_vm_vendor(traa_smbios_str(strs, send, p[5])))
                    *out_vm= 1;
                const char* s= traa_smbios_str(strs, send, p[7]);
                if (s && *s && !ser[0])
                    traa_strcopy(ser, sizeof(ser), s);
            }
            if (type == 127 || next + 2 > end)
                break;
            p= next + 2;
        }
        char comb[256]= {0};
        if (uuid[0] && ser[0])
            snprintf(comb, sizeof(comb), "%s|%s", uuid, ser);
        else if (uuid[0])
            traa_strcopy(comb, sizeof(comb), uuid);
        else if (ser[0])
            traa_strcopy(comb, sizeof(comb), ser);
        if (comb[0])
            traa_hash_factor(comb, out_board);
        crypto_wipe(comb, sizeof(comb));
    }
    crypto_wipe(buf, need);
    TRAA_FREE(buf);
}

static int traa_win_reg_str(const char* subkey, const char* name, char* buf,
                            size_t cap) {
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
#else
static int traa_read_line(const char* path, char* buf, size_t cap) {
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

TRAA_API int traa_collect_device_profile(traa_device_profile* out,
                                         const char* host_id) {
    if (!out)
        return 0;
    memset(out, 0, sizeof(*out));
    char raw[512];

#if defined(_WIN32)
    if (traa_win_reg_str("SOFTWARE\\Microsoft\\Cryptography", "MachineGuid",
                         raw, sizeof(raw)))
        traa_hash_factor(raw, out->machine_guid);
    traa_win_smbios(out->board, &out->vm);
    if (traa_win_reg_str("HARDWARE\\DESCRIPTION\\System\\BIOS",
                         "SystemManufacturer", raw, sizeof(raw)) &&
        traa_is_vm_vendor(raw))
        out->vm= 1;
    if (traa_win_reg_str("HARDWARE\\DESCRIPTION\\System\\BIOS",
                         "BaseBoardProduct", raw, sizeof(raw)) &&
        traa_is_vm_vendor(raw))
        out->vm= 1;
    if (traa_win_reg_str("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0",
                         "ProcessorNameString", raw, sizeof(raw)))
        traa_hash_factor(raw, out->cpu);
    char root[4]= "C:\\", windir[MAX_PATH]= {0};
    if (GetWindowsDirectoryA(windir, (UINT)sizeof(windir)) >= 3 &&
        windir[1] == ':')
        root[0]= windir[0];
    DWORD vol= 0;
    if (GetVolumeInformationA(root, NULL, 0, &vol, NULL, NULL, NULL, 0) &&
        vol) {
        snprintf(raw, sizeof(raw), "vol:%08lx", (unsigned long)vol);
        traa_hash_factor(raw, out->disk);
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
                traa_hash_factor(raw, out->tpm);
            } else if (type == REG_BINARY) {
                traa_hash_region(raw, (size_t)sz, out->tpm);
            }
        }
        RegCloseKey(tkey);
    }
    BOOL remote_dbg= FALSE;
    if (IsDebuggerPresent() ||
        (CheckRemoteDebuggerPresent(GetCurrentProcess(), &remote_dbg) &&
         remote_dbg))
        out->debugger= 1;
#if defined(_MSC_VER) && (defined(_M_X64) || defined(_M_IX86))
    int regs[4]= {0};
    __cpuid(regs, 1);
    if ((regs[2] & (1 << 31)) != 0)
        out->vm= 1;
#elif defined(__x86_64__) || defined(__i386__)
    unsigned int eax= 0, ebx= 0, ecx= 0, edx= 0;
    if (__get_cpuid(1, &eax, &ebx, &ecx, &edx) && (ecx & (1u << 31)) != 0)
        out->vm= 1;
#endif
#elif defined(__APPLE__)
    size_t len= sizeof(raw) - 1;
#if !defined(TARGET_OS_IPHONE) || !TARGET_OS_IPHONE
    uuid_t host_uuid;
    struct timespec ts= {1, 0};
    if (gethostuuid(host_uuid, &ts) == 0) {
        traa_hash_region(host_uuid, sizeof(host_uuid), out->machine_guid);
        crypto_wipe(host_uuid, sizeof(host_uuid));
    }
#endif
    if (sysctlbyname("hw.model", raw, &len, NULL, 0) == 0 && len > 0) {
        raw[len]= '\0';
        if (traa_is_vm_vendor(raw))
            out->vm= 1;
    }
    len= sizeof(raw) - 1;
    if (sysctlbyname("machdep.cpu.brand_string", raw, &len, NULL, 0) == 0 &&
        len > 0) {
        raw[len]= '\0';
        if (traa_is_vm_vendor(raw))
            out->vm= 1;
        traa_hash_factor(raw, out->cpu);
    } else {
        len= sizeof(raw) - 1;
        if (sysctlbyname("hw.machine", raw, &len, NULL, 0) == 0 && len > 0) {
            raw[len]= '\0';
            traa_hash_factor(raw, out->cpu);
        }
    }
    int hv= 0;
    len= sizeof(hv);
    if (sysctlbyname("kern.hv_vmm_present", &hv, &len, NULL, 0) == 0 && hv)
        out->vm= 1;
    int mib[4]= {CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()};
    struct kinfo_proc kp;
    memset(&kp, 0, sizeof(kp));
    len= sizeof(kp);
    if (sysctl(mib, 4, &kp, &len, NULL, 0) == 0 &&
        (kp.kp_proc.p_flag & P_TRACED) != 0)
        out->debugger= 1;
    if (getenv("DYLD_INSERT_LIBRARIES") && *getenv("DYLD_INSERT_LIBRARIES"))
        out->hooked= 1;
#elif defined(__ANDROID__)
    char prop[PROP_VALUE_MAX + 1];
    if (__system_property_get("ro.hardware", prop) > 0) {
        if (traa_is_vm_vendor(prop))
            out->vm= 1;
        traa_hash_factor(prop, out->cpu);
    }
    if (__system_property_get("ro.kernel.qemu", prop) > 0 && prop[0] == '1')
        out->vm= 1;
    FILE* fp= fopen("/proc/self/status", "r");
    if (fp) {
        char line[256];
        while (fgets(line, (int)sizeof(line), fp)) {
            if (!strncmp(line, "TracerPid:", 10)) {
                if (strtol(line + 10, NULL, 10) > 0)
                    out->debugger= 1;
                break;
            }
        }
        fclose(fp);
    }
    if (getenv("LD_PRELOAD") && *getenv("LD_PRELOAD"))
        out->hooked= 1;
#elif defined(__FreeBSD__) || defined(__OpenBSD__) || defined(__NetBSD__) ||   \
    defined(__DragonFly__)
    size_t len= sizeof(raw) - 1;
    if (sysctlbyname("kern.hostuuid", raw, &len, NULL, 0) == 0 && len > 0) {
        raw[len]= '\0';
        traa_hash_factor(raw, out->machine_guid);
    } else if (traa_read_line("/etc/hostid", raw, sizeof(raw))) {
        traa_hash_factor(raw, out->machine_guid);
    }
    len= sizeof(raw) - 1;
    if (sysctlbyname("hw.model", raw, &len, NULL, 0) == 0 && len > 0) {
        raw[len]= '\0';
        if (traa_is_vm_vendor(raw))
            out->vm= 1;
        traa_hash_factor(raw, out->cpu);
    }
    int vmg= 0;
    len= sizeof(vmg);
    if (sysctlbyname("kern.vm_guest", &vmg, &len, NULL, 0) == 0 && vmg > 0)
        out->vm= 1;
    if (getenv("LD_PRELOAD") && *getenv("LD_PRELOAD"))
        out->hooked= 1;
#else
    if (traa_read_line("/etc/machine-id", raw, sizeof(raw)) ||
        traa_read_line("/var/lib/dbus/machine-id", raw, sizeof(raw)))
        traa_hash_factor(raw, out->machine_guid);
    if (traa_read_line("/sys/class/dmi/id/board_serial", raw, sizeof(raw)) ||
        traa_read_line("/sys/class/dmi/id/product_uuid", raw, sizeof(raw)))
        traa_hash_factor(raw, out->board);
    if ((traa_read_line("/sys/class/dmi/id/sys_vendor", raw, sizeof(raw)) &&
         traa_is_vm_vendor(raw)) ||
        (traa_read_line("/sys/class/dmi/id/product_name", raw, sizeof(raw)) &&
         traa_is_vm_vendor(raw)))
        out->vm= 1;
    FILE* fp= fopen("/proc/cpuinfo", "r");
    if (fp) {
        char line[512];
        while (fgets(line, (int)sizeof(line), fp)) {
            if (!out->cpu[0] && (!strncmp(line, "model name", 10) ||
                                 !strncmp(line, "Hardware", 8) ||
                                 !strncmp(line, "Processor", 9))) {
                char* col= strchr(line, ':');
                if (col)
                    traa_hash_factor(col + 1, out->cpu);
            }
            if (!strncmp(line, "flags", 5) &&
                traa_contains_ci(line, "hypervisor"))
                out->vm= 1;
        }
        fclose(fp);
    }
    static const char* disks[]= {"/sys/block/nvme0n1/serial",
                                 "/sys/block/sda/device/serial",
                                 "/sys/block/vda/serial"};
    for (size_t i= 0; i < sizeof(disks) / sizeof(*disks); i++)
        if (traa_read_line(disks[i], raw, sizeof(raw)) &&
            traa_hash_factor(raw, out->disk))
            break;
    if (!out->cpu[0]) {
        struct utsname u;
        if (uname(&u) == 0 && u.machine[0]) {
            snprintf(raw, sizeof(raw), "%s|%s", u.sysname, u.machine);
            traa_hash_factor(raw, out->cpu);
        }
    }
    fp= fopen("/proc/self/status", "r");
    if (fp) {
        char line[256];
        while (fgets(line, (int)sizeof(line), fp)) {
            if (!strncmp(line, "TracerPid:", 10)) {
                if (strtol(line + 10, NULL, 10) > 0)
                    out->debugger= 1;
                break;
            }
        }
        fclose(fp);
    }
    if (getenv("LD_PRELOAD") && *getenv("LD_PRELOAD"))
        out->hooked= 1;
#endif

    if (host_id && *host_id) {
        if (!traa_hash_factor(host_id, out->machine_guid)) {
            crypto_wipe(raw, sizeof(raw));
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
            traa_strcopy(host, sizeof(host), "unknown");
#else
        if (gethostname(host, sizeof(host) - 1) != 0 || !host[0])
            traa_strcopy(host, sizeof(host), "unknown");
#endif
        n= snprintf(comb, sizeof(comb), "v1:host:%s", host);
    }
    int ok= n > 0 && traa_hash_region(comb, (size_t)n, out->device_id);
    crypto_wipe(raw, sizeof(raw));
    crypto_wipe(comb, sizeof(comb));
    return ok;
}

#endif
