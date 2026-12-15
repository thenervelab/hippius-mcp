# @hippius/mcp — Official Hippius MCP Server

Official [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for [Hippius](https://hippius.com), giving coding and autonomous agents one unified toolset across:

- **Confidential Sandboxes (AMD SEV-SNP)** — launch ephemeral or `--persistent` (`stop`/`start`) hardware-attested VMs (`nano` `1 vCPU / 2 GiB` `$0.020/hr` with `10 h/month` free after `$1`, `small` `1 vCPU / 4 GiB` `$0.039/hr`, `medium`, `large`), execute commands and background jobs over end-to-end TLS 1.3 Ed25519 RA-TLS mTLS, transfer files up to 512 MiB, verify owner-signed execution receipts offline, and promote sandboxes to full Confidential VMs (`convert-to-vm`).
- **Confidential VMs & Sealed Self-Custody (`--sealed`)** — AMD SEV-SNP virtual machines, customer-held Zero-KBS LUKS2 disk keys, Managed Kubernetes, Managed PostgreSQL, App Engine, and GitHub Actions Runners.
- **Object Storage (S3) & Hub Registry** — S3-compatible buckets (including per-bucket daily storage usage & cost allocation), scoped credentials (written directly to mode-`0600` local files, never exposed in chat transcripts), and OCI / model registry namespaces.
- **Authoritative DNS (`hippiusdns.com`) & CDN/WAF** — DNSSEC-signed zones, records, custom hostnames, edge caching, and Managed Agentic Offensive Frameworks (AOF) Shield.
- **Accounts, Projects & Billing** — Free Plan v3 status, Hippius Pro (`$10/mo`), live balances, compute price catalogs, headless dual-signature wallet sign-in (`hippius auth wallet`), USDC `x402` on Base (`$1+`), Bittensor SN75 Gamma, TAO, and card (`$5+`) top-ups.
- **Universal `hippius` Discovery (`hippius_cli_search` + `hippius_cli_run`)** — search and execution over all ~200 commands in `hippius schema` without flooding your agent's context window.

`@hippius/mcp` is a zero-dependency Node.js (`>= 20`) launcher that invokes a verified `hippius mcp` (`0.29.0+`) binary on `PATH` (or bootstraps the pinned `v0.30.0` `hippius` release into `~/.cache/hippius/bin/hippius`, verifying both its compiled-in SHA-256 digest and its Sigstore `cosign` bundle when `cosign >= 3` is installed).

## Quick Setup (1 Line)

### Claude Code

```sh
# Via Python / uvx from PyPI (`hippius` binary wheel):
claude mcp add hippius -- uvx --from "hippius>=0.30.0" hippius mcp

# Or via Node / npx pinned to release tag v0.30.0 (auto-bootstraps hippius v0.30.0 if not installed):
claude mcp add hippius -- npx -y github:thenervelab/hippius-mcp#v0.30.0

# Or directly when hippius is installed (`pip install -U hippius` or `brew install thenervelab/tap/hippius`):
claude mcp add hippius -- hippius mcp
```

### Cursor / Claude Desktop / Windsurf (`mcp.json`)

```json
{
  "mcpServers": {
    "hippius": {
      "command": "npx",
      "args": ["-y", "github:thenervelab/hippius-mcp#v0.30.0"]
    }
  }
}
```

### OpenAI Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.hippius]
command = "npx"
args = ["-y", "github:thenervelab/hippius-mcp#v0.30.0"]
```

## Authentication

Sign in once on your machine via browser device code (or generate/use a 12-word wallet key headlessly via `hippius auth wallet --phrase-file ~/.hippius/wallet.phrase --generate --yes`), or pass `HIPPIUS_TOKEN` in the MCP server environment:

```sh
pip install --upgrade hippius
hippius auth login --web --scopes billing,compute,dns,read,registry,storage,sandbox,account
```

## Safety Controls

- **Read-only mode:** pass `--read-only` (`hippius mcp --read-only` or `npx -y github:thenervelab/hippius-mcp#v0.30.0 --read-only`) to disable all mutating calls and allow only reads and `--dry-run` previews.
- **Explicit write confirmation:** mutating or billable operations require `"confirm": true` (or `"dry_run": true` to preview requests without spending).
- **Zero raw secrets in chat context:** `--reveal` is blocked in MCP; credential creation tools write secrets directly to mode-`0600` local files via `secret_file`.

## Launcher Environment Variables

| Variable | Effect |
|---|---|
| `HIPPIUS_BIN` | Run this `hippius` binary. Fails if it is missing or older than `0.29.0`. |
| `HIPPIUS_MCP_NO_BOOTSTRAP=1` | Never download; fail if no `hippius` binary is installed. |
| `HIPPIUS_MCP_CLI_VERSION` | Download a specific release tag instead of the pinned `v0.30.0` release. |
| `HIPPIUS_INSTALL_REQUIRE_COSIGN=1` | Refuse to download without `cosign` 3.0 or later. |
| `HIPPIUS_INSTALL_SKIP_SIGNATURE=1` | Skip the `cosign` check (compiled-in pinned SHA-256 digest is still enforced). |

## License

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
