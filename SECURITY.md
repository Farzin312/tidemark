# Security

## Report a vulnerability privately

Use **Security → Report a vulnerability** on the project's source host when private reporting is available. For a privately hosted fork, contact the instance administrator through your existing private support channel. If the upstream project has no private reporting channel listed, ask a maintainer for one before sharing details.

Include the affected revision, deployment mode, observed impact and the smallest reproduction you can share using synthetic records. Redact cookies, tokens, provider keys, database URLs and personal health data. Keep the report and any reproducer private while maintainers assess the issue and prepare a fix.

## Accounts and tenant boundaries

Tidemark hashes passwords using Argon2id with 19 MiB of memory, two iterations and one lane. It uses an encrypted compact JWE session cookie with issuer, audience, expiry, user ID and session epoch. Production cookies use the `__Host-` prefix, Secure, HttpOnly, Path=/ and SameSite=Lax. Session resolution checks account status and the current epoch. Logging out everywhere invalidates earlier sessions.

The initial owner supplies the setup token on a clean installation. Multi-user registration requires an email-bound, single-use invitation. User transactions scope reads and writes by owner. In multi-user mode, PostgreSQL also applies row-level security using `SET LOCAL ROLE cadence_app` and a transaction-local tenant ID. Composite owner foreign keys protect related rows. Database administrators, migration jobs, system services and anyone with a full dump are inside the instance's trust boundary.

## Provider keys and network access

B-01 envelope encryption generates a random data encryption key (DEK) for each stored provider secret. AES-256-GCM authenticates the encrypted secret against the model connection ID and owner. HKDF-SHA256 derives a versioned wrapping key from the instance master key. A separately authenticated envelope wraps the DEK using the connection ID and key version. This allows a key rotation to rewrap DEKs while retaining the original secret ciphertext. Restoring a database that contains provider connections requires the matching master key. Changing the key in the environment alone does not perform a rotation.

The egress guard checks the URL and every resolved address, then pins the connection to an approved address. Under `strict_public`, food sources and public model requests require HTTPS on the default port and public unicast addresses. The opt-in `model_provider` profile permits HTTP(S) to private and loopback model servers. Both profiles reject cloud metadata, link-local, multicast and reserved addresses. The guarded transport checks each permitted redirect hop and the model adapter disables redirects. Limit access to private network services from a shared deployment.

## MCP, agent writes and exports

MCP uses OAuth 2.1 authorization-code flow with PKCE S256. RFC 8707 binds the grant to the canonical MCP resource URI. Cadence checks client, audience, expiry and scopes, stores hashes of opaque tokens, rotates refresh tokens and revokes the grant family on detected reuse. The worker retains consumed credentials needed to detect replay while their family remains usable. Client names are self-reported. Review the redirect destination and scopes during consent.

The tool registry computes an effective risk tier from the operation and its context. Ambiguous food resolution or untrusted content in an agent run can escalate an otherwise automatic write to confirmation. Tier 2 requires confirmation and tier 3 creates a proposal for review. Structured validation, tenant scoping and an audit record apply to the execution path. Treat data sent to a hosted model or MCP client as disclosed to that provider.

CSV export neutralizes spreadsheet formula prefixes in textual cells and escapes CSV fields. JSON export carries source and license information. Database backups contain the complete instance's records. Restore only archives from a trusted source and grant access to exports as you would to the original data.
