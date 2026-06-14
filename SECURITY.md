# Security Policy

Device Snapshot Center controls remote devices. Treat every deployment as security-sensitive.

## Supported Versions

Only the latest commit on `main` receives security fixes during the current pre-release phase.

## Reporting a Vulnerability

Do not open a public issue for vulnerabilities, credentials, tokens, or exploit details. Use GitHub private vulnerability reporting for this repository. Include affected version, reproduction steps, impact, and a proposed mitigation when available.

## Security Boundaries

- Remote capabilities must remain disabled until explicitly enabled in agent configuration.
- The agent may only execute actions in the documented allowlist.
- Arbitrary shell commands, unrestricted file access, stealth persistence, and attempts to bypass Windows Secure Desktop are out of scope.
- Windows UAC, lock screen, Session 0, sleep, and hibernate are operating-system boundaries. The project must fail closed when an interactive desktop is unavailable.
- Production deployments must use HTTPS, strong unique admin credentials, a strong enrollment code, and a restricted upload directory outside the public web root.
- Operators must rotate credentials and agent enrollment after suspected compromise.

## Disclosure

Please allow maintainers reasonable time to validate and release a fix before public disclosure.
