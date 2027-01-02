# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `main` / `0.4.x` | Yes |
| `< 0.4.0` | No — please upgrade |

## Reporting a Vulnerability

**Do not disclose security vulnerabilities in public issues or pull requests.**

Report privately via [GitHub Security Advisories](https://github.com/abrck/TraaAuth/security/advisories/new) with:

1. Affected component & version (server commit/tag, desktop/WebUI, or C11 SDK).
2. Impact (e.g. auth bypass, cross-app isolation breach, sandbox escape, protocol flaw, credential leak).
3. Minimal reproduction steps or PoC (never test against other people's instances).

We acknowledge reports within **3 business days**, prioritize critical fixes, and coordinate disclosure once a patch is released.

## Deployment Baseline

- Never expose the management port (`8080`) in plaintext to the public internet—always proxy over HTTPS and restrict source IPs.
- Never embed admin credentials or session tokens in distributed client binaries.
- Encrypt off-site backups; `/data` contains the Ed25519 signing private key and license records.
