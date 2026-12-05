# Security Policy & Audit Notes — gs-knowledge-vault

## Secret & Environment Hygiene
- Never commit `.env`, `.env.local`, `.env.production`, private keys (`*.pem`, `*.key`), or credentials to Git.
- Always use `.env.example` with non-sensitive placeholders for documentation and onboarding.
- Client-side prefixes (`NEXT_PUBLIC_*`, `VITE_*`, `REACT_APP_*`, `EXPO_PUBLIC_*`) are bundled into browser code and must **never** hold secrets.

## Automated Scan Findings
- **Git-tracked `.env` / key files**: None detected
- **Client-exposed sensitive variable names**: None detected
- **Working-tree / HEAD secret pattern hits**: 0 (None detected)

## Reporting a Vulnerability
Rotate any exposed credentials immediately and scrub git history (`git filter-repo` or BFG) before pushing to remote repositories.
