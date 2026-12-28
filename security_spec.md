# PhotoClipper Firestore Security Specification

## 1. Data Invariants
1. **Default Deny**: All unmatched paths are strictly denied (`match /{document=**} { allow read, write: if false; }`).
2. **Zero PII & Mandatory Privacy Scrubbing**: `/extension_logs/{logId}` stores exclusively anonymized technical telemetry; every document MUST carry `privacyScrubbed == true` and `schemaVersion == 1`.
3. **Append-Only Immutability**: Once created, an `extension_logs` document can NEVER be updated (`allow update: if false;`), eliminating all update-gap and privilege escalation surfaces.
4. **Strict Key & Size Bounds**: Every creation payload MUST contain exact required keys (`hasAll` + `hasOnly`) with bounded string lengths, valid enum values, valid ID pattern (`^[a-zA-Z0-9_\-]+$`), valid JPEG data URL prefix (or empty string) on `blurredPreviewDataUrl`, and server-enforced timestamp (`createdAt == request.time`).
5. **Admin-Only Deletion**: Deleting documents from `/extension_logs/{logId}` requires an authenticated user with verified email matching the bootstrapped admin account (`mvputribgst@gmail.com` with `email_verified == true`).
6. **Non-Blanket List Queries**: `allow list` explicitly evaluates `resource.data.privacyScrubbed == true` so unscrubbed records can never be listed.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Ghost/Shadow Field Injection**: Valid log payload + extra unexpected key `isAdmin: true`.
2. **Unscrubbed Data Bypass**: `privacyScrubbed: false` on create.
3. **Spoofed Client Timestamp**: `createdAt` set to a forged past/future timestamp instead of `request.time`.
4. **Invalid Category Enum**: `category: "arbitrary_dump"`.
5. **Invalid Level Enum**: `level: "SUPER_DEBUG"`.
6. **ID Poisoning**: Document ID containing slashes, spaces, or >128 characters.
7. **Denial-of-Wallet Message Bloat**: `message` string > 2,000 characters.
8. **XSS / Non-JPEG Preview Injection**: `blurredPreviewDataUrl` set to `"javascript:alert(1)"` or `"data:text/html;base64,..."`.
9. **Oversized Preview Bloat**: `blurredPreviewDataUrl` > 90,000 characters.
10. **Negative / Non-Numeric Duration**: `durationMs: -50` or `durationMs: "fast"`.
11. **Immutable Update Attempt**: Attempting `update` on any existing `/extension_logs/{logId}` document (even by admin).
12. **Unauthenticated / Spoofed-Email Delete**: Attempting `delete` without auth or with `email_verified: false`.
