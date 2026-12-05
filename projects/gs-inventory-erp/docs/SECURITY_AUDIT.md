# Security Audit — GS Inventory & Purchase Order ERP

- **Authentication:** scrypt password hashing with random salt + `crypto.timingSafeEqual`.
- **Authorization:** Fail-closed Bearer JWT verification + role-based checks (`admin`, `editor`, `viewer`).
- **Webhooks:** HMAC-SHA256 `X-GS-Signature` verification with constant-time comparison.
- **SQL Safety:** Parameterized queries throughout.
- **Secret Isolation:** No committed secrets; `.env.example` template only.
