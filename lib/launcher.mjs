import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";

export const MIN_HIPC_VERSION = "0.28.0";
export const CLI_REPO = "thenervelab/hippius-cli";
export const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

/**
 * Parse a strict `MAJOR.MINOR.PATCH` semver string into a 3-tuple of integers.
 * @param {string} raw
 * @returns {[number, number, number] | null}
 */
export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^hipc\s+/i, "").replace(/^v/, "");
  const m = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(trimmed);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/**
 * Compare two `MAJOR.MINOR.PATCH` versions (`-1`, `0`, or `1`).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`invalid semver comparison: ${String(a)} vs ${String(b)}`);
  }
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

/**
 * Map `(process.platform, process.arch)` to a `hipc` release target triple.
 * @param {string} platform
 * @param {string} arch
 * @returns {string}
 */
export function resolvePlatformTarget(platform = process.platform, arch = process.arch) {
  if (platform === "darwin" && arch === "arm64") return "aarch64-apple-darwin";
  if (platform === "darwin" && arch === "x64") return "x86_64-apple-darwin";
  if (platform === "linux" && arch === "x64") return "x86_64-unknown-linux-musl";
  if (platform === "linux" && arch === "arm64") return "aarch64-unknown-linux-musl";
  throw new Error(
    `unsupported platform ${platform}/${arch}; hipc supports macOS (arm64, x64) and Linux (x64, arm64)`
  );
}

/**
 * Parse a `SHA256SUMS` document into a map of `filename -> lowercase sha256 hex`.
 * Rejects path separators and malformed digests.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseSha256Sums(text) {
  const out = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = /^([0-9a-fA-F]{64})\s+\*?([A-Za-z0-9._-]+)$/.exec(line);
    if (!m) {
      throw new Error(`malformed line in SHA256SUMS: ${line}`);
    }
    const [, digest, filename] = m;
    if (filename === "." || filename === ".." || filename.includes("/")) {
      throw new Error(`unsafe filename in SHA256SUMS: ${filename}`);
    }
    out.set(filename, digest.toLowerCase());
  }
  return out;
}

/**
 * Compute SHA-256 of a local file and compare against expected lowercase hex digest.
 * @param {string} filePath
 * @param {string} expectedHex
 */
export function verifySha256File(filePath, expectedHex) {
  if (!/^[0-9a-f]{64}$/.test(expectedHex)) {
    throw new Error(`invalid expected SHA-256 digest: ${expectedHex}`);
  }
  const actual = createHash("sha256").update(readFileSync(filePath)).digest("hex");
  if (actual !== expectedHex) {
    throw new Error(`SHA-256 mismatch for ${path.basename(filePath)}: expected ${expectedHex}, got ${actual}`);
  }
}

/**
 * Check that a candidate executable is a regular file (or safe symlink to one),
 * not world-writable, and reports `hipc >= minVersion`.
 * @param {string} binPath
 * @param {string} minVersion
 * @returns {{ path: string, version: string } | null}
 */
export function probeHipcBinary(binPath, minVersion = MIN_HIPC_VERSION) {
  try {
    if (!existsSync(binPath)) return null;
    const st = statSync(binPath);
    if (!st.isFile()) return null;
    if (process.platform !== "win32" && (st.mode & 0o002) !== 0) {
      throw new Error(`refusing world-writable hipc binary: ${binPath}`);
    }
    const stdout = execFileSync(binPath, ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    }).trim();
    if (!parseSemver(stdout)) return null;
    const normalized = parseSemver(stdout).join(".");
    if (compareSemver(normalized, minVersion) < 0) return null;
    return { path: binPath, version: normalized };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("refusing world-writable")) {
      throw err;
    }
    return null;
  }
}

/**
 * Locate an installed `hipc` binary meeting `minVersion`.
 * If `env.HIPC_BIN` is explicitly set, fails closed when that path is missing or too old.
 * @param {{ env?: NodeJS.ProcessEnv, homeDir?: string, minVersion?: string }} opts
 * @returns {{ path: string, version: string } | null}
 */
export function findInstalledHipc(opts = {}) {
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const minVersion = opts.minVersion ?? MIN_HIPC_VERSION;

  if (env.HIPC_BIN) {
    const probed = probeHipcBinary(env.HIPC_BIN, minVersion);
    if (!probed) {
      throw new Error(
        `HIPC_BIN (${env.HIPC_BIN}) is missing, not executable, or older than hipc ${minVersion}`
      );
    }
    return probed;
  }

  const candidates = [];
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, "hipc"));
  }
  candidates.push(
    path.join(homeDir, ".local", "bin", "hipc"),
    path.join(homeDir, ".cache", "hippius", "bin", "hipc"),
    "/opt/homebrew/bin/hipc",
    "/usr/local/bin/hipc"
  );

  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    const probed = probeHipcBinary(candidate, minVersion);
    if (probed) return probed;
  }
  return null;
}

/**
 * Download an HTTPS URL to `destFile`, enforcing TLS and an explicit host allowlist across redirects.
 * @param {string} urlStr
 * @param {string} destFile
 * @param {number} maxRedirects
 * @returns {Promise<string>} Final URL (or redirect Location header inspected for latest tag)
 */
function downloadHttps(urlStr, destFile, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:") {
      reject(new Error(`refusing non-HTTPS download URL: ${urlStr}`));
      return;
    }
    if (!ALLOWED_DOWNLOAD_HOSTS.has(parsed.hostname)) {
      reject(new Error(`refusing untrusted download host: ${parsed.hostname}`));
      return;
    }
    const req = https.get(
      parsed,
      {
        minVersion: "TLSv1.2",
        headers: { "User-Agent": "@hippius/mcp" },
      },
      (res) => {
        const code = res.statusCode ?? 0;
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume();
          if (maxRedirects <= 0) {
            reject(new Error(`too many redirects fetching ${urlStr}`));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          downloadHttps(nextUrl, destFile, maxRedirects - 1).then(resolve, reject);
          return;
        }
        if (code !== 200) {
          res.resume();
          reject(new Error(`HTTP ${code} fetching ${urlStr}`));
          return;
        }
        const out = createWriteStream(destFile, { mode: 0o600 });
        res.pipe(out);
        out.on("finish", () => {
          out.close(() => resolve(urlStr));
        });
        out.on("error", reject);
      }
    );
    req.on("error", reject);
    req.setTimeout(60_000, () => {
      req.destroy(new Error(`timeout fetching ${urlStr}`));
    });
  });
}

/**
 * Resolve the latest `vX.Y.Z` tag of `thenervelab/hippius-cli` by following GitHub's `/releases/latest` redirect.
 * @returns {Promise<string>} Tag string such as `v0.28.0`
 */
function resolveLatestReleaseTag() {
  return new Promise((resolve, reject) => {
    const req = https.request(
      "https://github.com/thenervelab/hippius-cli/releases/latest",
      {
        method: "HEAD",
        minVersion: "TLSv1.2",
        headers: { "User-Agent": "@hippius/mcp" },
      },
      (res) => {
        res.resume();
        const loc = res.headers.location ?? "";
        const m = /\/releases\/tag\/(v[0-9]+\.[0-9]+\.[0-9]+)$/.exec(loc);
        if (!m) {
          reject(new Error(`unable to resolve latest hipc release tag from ${loc || "GitHub"}`));
          return;
        }
        resolve(m[1]);
      }
    );
    req.on("error", reject);
    req.setTimeout(15_000, () => {
      req.destroy(new Error("timeout resolving latest hipc release tag"));
    });
    req.end();
  });
}

/**
 * Bootstrap `hipc` from official signed GitHub Releases into `~/.cache/hippius/bin/hipc`.
 * All log lines go strictly to `stderr` so `stdout` stays clean for MCP JSON-RPC frames.
 * @param {{ env?: NodeJS.ProcessEnv, homeDir?: string, minVersion?: string }} opts
 * @returns {Promise<{ path: string, version: string }>}
 */
export async function bootstrapHipc(opts = {}) {
  const env = opts.env ?? process.env;
  const homeDir = opts.homeDir ?? os.homedir();
  const minVersion = opts.minVersion ?? MIN_HIPC_VERSION;

  if (env.HIPPIUS_MCP_NO_BOOTSTRAP === "1") {
    throw new Error(
      `hipc >= ${minVersion} not found and HIPPIUS_MCP_NO_BOOTSTRAP=1 is set; install via 'pip install -U hippius' or 'brew install thenervelab/tap/hipc'`
    );
  }

  const target = resolvePlatformTarget();
  const pinnedRaw = env.HIPPIUS_MCP_HIPC_VERSION?.trim();
  let tag;
  if (pinnedRaw) {
    const parsed = parseSemver(pinnedRaw);
    if (!parsed) {
      throw new Error(`invalid HIPPIUS_MCP_HIPC_VERSION: ${pinnedRaw}`);
    }
    tag = `v${parsed.join(".")}`;
  } else {
    tag = await resolveLatestReleaseTag();
  }

  if (compareSemver(tag, minVersion) < 0) {
    throw new Error(`resolved release ${tag} is older than required hipc ${minVersion}`);
  }

  const cacheBinDir = path.join(homeDir, ".cache", "hippius", "bin");
  mkdirSync(cacheBinDir, { recursive: true, mode: 0o700 });
  chmodSync(cacheBinDir, 0o700);

  const tmpDir = mkdtempSync(path.join(cacheBinDir, ".bootstrap-"));
  try {
    const tarballName = `hipc-${target}.tar.gz`;
    const baseUrl = `https://github.com/${CLI_REPO}/releases/download/${tag}`;
    const sumsPath = path.join(tmpDir, "SHA256SUMS");
    const bundlePath = path.join(tmpDir, "SHA256SUMS.sigstore.json");
    const tarballPath = path.join(tmpDir, tarballName);

    process.stderr.write(`[hippius-mcp] bootstrapping hipc ${tag} (${target})...\n`);
    await downloadHttps(`${baseUrl}/SHA256SUMS`, sumsPath);
    await downloadHttps(`${baseUrl}/${tarballName}`, tarballPath);

    const requireCosign = env.HIPC_INSTALL_REQUIRE_COSIGN === "1";
    let cosignMajor = 0;
    try {
      const cosignOut = execFileSync("cosign", ["version"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      });
      const cm = /v?([0-9]+)\.[0-9]+\.[0-9]+/.exec(cosignOut);
      if (cm) cosignMajor = Number(cm[1]);
    } catch {
      cosignMajor = 0;
    }

    if (cosignMajor >= 3) {
      await downloadHttps(`${baseUrl}/SHA256SUMS.sigstore.json`, bundlePath);
      execFileSync(
        "cosign",
        [
          "verify-blob",
          sumsPath,
          "--bundle",
          bundlePath,
          "--certificate-identity",
          `https://github.com/${CLI_REPO}/.github/workflows/release.yml@refs/tags/${tag}`,
          "--certificate-oidc-issuer",
          "https://token.actions.githubusercontent.com",
        ],
        { stdio: ["ignore", "ignore", "pipe"], timeout: 15_000 }
      );
    } else if (requireCosign) {
      throw new Error("HIPC_INSTALL_REQUIRE_COSIGN=1 requires cosign >= 3.0 on PATH");
    }

    const sums = parseSha256Sums(readFileSync(sumsPath, "utf8"));
    const expectedHash = sums.get(tarballName);
    if (!expectedHash) {
      throw new Error(`${tarballName} not found in ${tag} SHA256SUMS`);
    }
    verifySha256File(tarballPath, expectedHash);

    const extractDir = path.join(tmpDir, "extract");
    mkdirSync(extractDir, { mode: 0o700 });
    execFileSync("tar", ["-xzf", tarballPath, "-C", extractDir, "hipc"], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 15_000,
    });

    const extractedBin = path.join(extractDir, "hipc");
    const lst = lstatSync(extractedBin);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      throw new Error("extracted hipc archive member is not a regular file");
    }
    chmodSync(extractedBin, 0o700);

    const probed = probeHipcBinary(extractedBin, minVersion);
    if (!probed) {
      throw new Error(`downloaded hipc ${tag} failed --version verification`);
    }

    const finalBin = path.join(cacheBinDir, `hipc-${tag.slice(1)}`);
    const activeBin = path.join(cacheBinDir, "hipc");
    renameSync(extractedBin, finalBin);
    // Copy/atomic move to `hipc` too so future runs find it immediately.
    const stageActive = path.join(tmpDir, "hipc-active");
    execFileSync("cp", [finalBin, stageActive], { stdio: "ignore" });
    chmodSync(stageActive, 0o700);
    renameSync(stageActive, activeBin);

    return { path: activeBin, version: probed.version };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Resolve or bootstrap `hipc`, then launch `hipc mcp` inheriting stdio pipes cleanly.
 * @param {string[]} extraArgs
 * @returns {Promise<number>}
 */
export async function runMcp(extraArgs = process.argv.slice(2)) {
  let resolved = findInstalledHipc();
  if (!resolved) {
    resolved = await bootstrapHipc();
  }

  return new Promise((resolve, reject) => {
    const child = spawn(resolved.path, ["mcp", ...extraArgs], {
      stdio: "inherit",
      env: process.env,
    });
    const forwardSignal = (sig) => {
      if (!child.killed) child.kill(sig);
    };
    process.on("SIGINT", forwardSignal);
    process.on("SIGTERM", forwardSignal);
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      process.off("SIGINT", forwardSignal);
      process.off("SIGTERM", forwardSignal);
      if (signal) {
        resolve(128);
      } else {
        resolve(code ?? 1);
      }
    });
  });
}
