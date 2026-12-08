# Security Specification — CasaConta IA

## Data Invariants
1. Only Google-authenticated users with `email_verified == true` whose lowercased email SHA-256 hash exists in `authorizedEmails/{emailHash}` with `active == true` (or the bootstrapped admin) can access family data.
2. Only admins (`role == 'admin'`) can authorize/revoke emails or alter `config/app` (`storageMode`, `monthlyBudget`).
3. Every `purchases/{purchaseId}` write requires valid schema, bounded strings, non-negative totals, `addedByUid == request.auth.uid`, and `createdAt == request.time`.
4. Every `items/{itemId}` create requires an atomic parent `purchases/{purchaseId}` via `existsAfter()`.
5. `dedupFiscal/{fiscalKey}` forbids updates (`allow update: if false`), ensuring deterministic 44-digit fiscal keys cannot be overwritten or duplicated.
6. `auditLogs/{logId}` is append-only (`allow update, delete: if false`).
7. Non-admins cannot read `authorizedEmails` of other users (`get` restricted to self or admin; `list` restricted to admin).

## Dirty Dozen Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. Unauthenticated read on `/purchases/any`.
2. Signed-in user with `email_verified: false` reading `/config/app`.
3. Signed-in verified user not in `authorizedEmails` listing `/purchases`.
4. Non-admin member attempting to `list` `/authorizedEmails`.
5. Non-admin member attempting to update `/config/app` to change `storageMode`.
6. Non-admin member inserting `/authorizedEmails/{hash}` with `role: "admin"` (privilege escalation).
7. Authorized member creating `/purchases/{id}` with `addedByUid` spoofed to another UID.
8. Authorized member creating `/purchases/{id}` with extra shadow field `isVerified: true` (fails `hasOnly`).
9. Authorized member creating `/purchases/{id}` with 1MB junk `storeName` (fails `.size() <= 160`).
10. Authorized member creating `/purchases/bad!id` with invalid path characters (fails `isValidId`).
11. Authorized member creating `/items/{id}` pointing to a non-existent `purchaseId` (fails `existsAfter`).
12. Authorized member updating `/dedupFiscal/{fiscalKey}` to overwrite an existing receipt (fails `allow update: if false`).
