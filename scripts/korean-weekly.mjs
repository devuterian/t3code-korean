// Weekly Korean fork maintenance. No workspace dependencies before install.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";

const root = NodePath.resolve(import.meta.dirname, "..");
process.chdir(root);
// Restrict cache files without changing permissions inherited by pnpm or Git.
const cache = NodePath.join(NodeOS.homedir(), ".cache/t3code-korean-weekly");
const upstream = "pingdotgg/t3code",
  fork = "devuterian/t3code-korean";
const apps = ["web", "mobile", "desktop"];
const [, , command, ...args] = process.argv;
const now = () => new Date().toISOString();
const deadline =
  command === "gate" || args.includes("--gate-check") ? Date.now() + 39000 : Infinity;
const read = (file) => NodeFS.readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const print = (data) => console.log(JSON.stringify(data));
function requireOk(ok, message) {
  if (!ok) throw new Error(message);
}
function save(name, data) {
  const file = NodePath.join(cache, name),
    tmp = `${file}.${process.pid}__del-tmp`;
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
  NodeFS.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  NodeFS.renameSync(tmp, file);
  return file;
}
function run(bin, argv, options = {}) {
  const timeout = Math.min(options.timeout ?? 20000, deadline - Date.now());
  requireOk(timeout > 0, "timeout");
  const r = NodeChildProcess.spawnSync(bin, argv, {
    encoding: "utf8",
    maxBuffer: 64 << 20,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
    ...options,
    timeout,
    killSignal: "SIGKILL",
  });
  requireOk(!r.error && r.status !== null, `${bin}: ${r.error?.code ?? r.signal}`);
  return r;
}
function exec(bin, argv, opts) {
  const r = run(bin, argv, opts);
  requireOk(r.status === 0, `${bin} ${argv[0]}: exit ${r.status}`);
  return r.stdout.trimEnd();
}
const git = (...args) => exec("git", args);
const gh = (...args) => JSON.parse(exec("gh", args));
const api = (endpoint) =>
  gh("api", "--paginate", "--slurp", `repos/${fork}/${endpoint}?per_page=100`);
const nightly = /^v(\d+\.\d+\.\d+)-nightly\.[\w.-]+$/;
function latest() {
  const tag = gh(
    "release",
    "list",
    "-R",
    upstream,
    "--limit",
    "20",
    "--json",
    "tagName,isDraft,isPrerelease",
  ).find((r) => r.isDraft === false && nightly.test(r.tagName))?.tagName;
  requireOk(tag, "nightly tag unavailable");
  return tag;
}
function previous() {
  return git("tag", "--merged", "HEAD", "--list", "v*-nightly.*", "--sort=-v:refname").split(
    "\n",
  )[0];
}
function version(tag) {
  const base = nightly.exec(tag)[1];
  const names = [
    ...api("releases")
      .flat()
      .map((r) => r.tag_name),
    ...api("tags")
      .flat()
      .map((t) => t.name),
  ];
  const prefix = `v${base}-ko.`;
  const suffixes = names
    .filter((n) => n.startsWith(prefix))
    .map((n) => n.slice(prefix.length))
    .filter((n) => /^\d+$/.test(n));
  return `${base}-ko.${Math.max(0, ...suffixes.map(Number)) + 1}`;
}
function rendering() {
  return [
    ["-x", "aerender"],
    ["-f", "blender.*(-b|--background|-a|-f)"],
  ].some((a) => {
    const r = run("pgrep", a, { timeout: 2000 });
    requireOk(r.status <= 1, "pgrep failed");
    return !r.status;
  });
}
function freeGB() {
  const { bavail, bsize } = NodeFS.statfsSync("/");
  return (bavail * bsize) / 1e9;
}
function gate() {
  const summary = { at: now() };
  function finish(reason, code) {
    save("gate-summary.json", { ...summary, reason, exit: code });
    process.exitCode = code ? 10 : 0;
  }
  try {
    if (rendering()) return finish("rendering", 1);
    summary.freeGB = freeGB();
    if (summary.freeGB < 15) return finish("low_disk", 1);
    summary.TAG = latest();
    summary.PREV = previous();
    if (summary.TAG !== summary.PREV) return finish("new_nightly", 0);
    const r = run(process.execPath, ["scripts/korean-weekly.mjs", "prs", "--gate-check"]);
    if (r.status === 0) return finish("pr_candidates", 0);
    if (r.status === 1 && JSON.parse(r.stdout).candidates === false) return finish("up_to_date", 1);
    throw new Error("PR check failed");
  } catch (e) {
    summary.error = e.message;
    return finish("gate_error", 0);
  }
}
function tree() {
  const branch = git("branch", "--show-current");
  const changes = git("status", "--porcelain", "-z").split("\0").filter(Boolean);
  const unpushed = git("log", "--oneline", "origin/korean..korean").split("\n").filter(Boolean);
  const behind = Number(git("rev-list", "--count", "korean..origin/korean"));
  return {
    branch,
    changes,
    unpushed,
    behind,
    warning: unpushed.length ? "미푸시 커밋 보호: 병합·푸시 중지" : undefined,
  };
}
function preflight() {
  const result = {
    ...tree(),
    freeGB: +freeGB().toFixed(2),
    rendering: rendering(),
    PREV: previous(),
  };
  try {
    result.oci =
      run("ssh", ["-oBatchMode=yes", "-oConnectTimeout=6", "instance-20260703-0538", "true"], {
        timeout: 8000,
      }).status === 0;
  } catch {
    result.oci = false;
  }
  try {
    result.TAG = latest();
    result.version = version(result.TAG);
  } catch (e) {
    result.error = e.message;
    process.exitCode = 1;
  }
  return result;
}
function merge(tag) {
  const t = tree();
  requireOk(
    t.branch === "korean" && !t.changes.length && !t.unpushed.length && !t.behind,
    "preflight: clean, synchronized korean required",
  );
  requireOk(!NodeFS.existsSync(git("rev-parse", "--git-path", "MERGE_HEAD")), "merge in progress");
  git("fetch", "upstream", `refs/tags/${tag}:refs/tags/${tag}`, "--no-tags");
  const r = run("git", ["-c", "rerere.enabled=false", "merge", "--no-ff", "--no-commit", tag], {
    timeout: 120000,
  });
  const files = new Map();
  for (const entry of git("ls-files", "-u", "-z").split("\0").filter(Boolean)) {
    const [meta, file] = [
      entry.slice(0, entry.indexOf("\t")),
      entry.slice(entry.indexOf("\t") + 1),
    ];
    const [mode, oid, stage] = meta.split(" ");
    if (!files.has(file)) files.set(file, { file, stages: {} });
    files.get(file).stages[stage] = { mode, oid };
  }
  // Leave even apparently trivial conflicts in the index for review (renames, modes, UD).
  const conflicts = [...files.values()].map((f) => ({
    ...f,
    status: { 1: "DD", 2: "AU", 3: "UA", 12: "UD", 13: "DU", 23: "AA", 123: "UU" }[
      Object.keys(f.stages).join("")
    ],
  }));
  const file = save("conflicts.json", { tag, conflicts });
  requireOk(!r.status || conflicts.length, `merge failed: ${r.status}`);
  if (conflicts.length) process.exitCode = 1;
  return { tag, conflicts: conflicts.length, file };
}
function logged(label, bin, argv, cwd = root) {
  const log = NodePath.join(cache, `${label}-${Date.now()}-${process.pid}.log`);
  const fd = NodeFS.openSync(log, "wx", 0o600);
  try {
    const r = run(bin, argv, { cwd, stdio: ["ignore", fd, fd], timeout: 3600000 });
    requireOk(!r.status, `${label}: exit ${r.status}`);
  } catch (e) {
    const lines = read(log).trimEnd().split("\n");
    e.details = {
      log,
      context: lines.length <= 80 ? lines : [...lines.slice(0, 40), "…", ...lines.slice(-40)],
    };
    throw e;
  } finally {
    NodeFS.closeSync(fd);
  }
}
const vp = NodePath.join(root, "node_modules/.bin/vp");
function check(tag) {
  const { engines, packageManager } = json("package.json");
  requireOk(process.versions.node === engines.node, `Node ${engines.node} required`);
  requireOk(
    `pnpm@${exec("pnpm", ["--version"])}` === packageManager.split("+")[0],
    `${packageManager} required`,
  );
  git("rev-parse", "--verify", `refs/tags/${tag}^{commit}`);
  logged("install", "pnpm", ["install", "--frozen-lockfile"]);
  const slots = process.env.CHECK_CHANGED_CONCURRENCY === "1" ? "1" : "2";
  logged("check", vp, ["run", "check:changed", tag, "--concurrency", slots, "--compact"]);
  return { tag, ok: true };
}
function i18n(verify) {
  if (!verify)
    for (const app of apps)
      logged(`generate-${app}`, vp, ["run", "i18n:generate"], NodePath.resolve("apps", app));
  const report = NodePath.join(cache, `missing-${process.pid}__del-tmp.json`);
  exec(process.execPath, ["scripts/korean-i18n-missing.mjs", "--json", report]);
  const data = json(report),
    counts = {},
    entries = [];
  let forbidden = 0;
  for (const app of apps) {
    requireOk(Array.isArray(data[app]), `missing report: ${app}`);
    const dir = `apps/${app}/src/i18n/translations`;
    const ko = json(`${dir}/ko.json`),
      en = json(`${dir}/en.json`);
    const keys = new Set(data[app].map((item) => item.key));
    for (const [key, source] of Object.entries(en)) {
      const val = ko[key];
      const blank = typeof val === "string" && !val.trim();
      if ((val == null || val === "" || blank) && !keys.has(key))
        data[app].push({ key, en: source, ko: val ?? null });
    }
    counts[app] = data[app].length;
    for (const item of data[app]) entries.push({ app, ...item });
    forbidden += Object.values(ko).filter((v) =>
      /합니다|입니다|됩니다|습니다|ㅂ니다|십시오|하시겠|해 주세요|주십시오|습니까|십니까/.test(
        JSON.stringify(v),
      ),
    ).length;
  }
  NodeFS.writeFileSync(report, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  NodeFS.renameSync(report, NodePath.join(cache, "missing.json"));
  if (verify) {
    try {
      logged("i18n-check", process.execPath, ["scripts/i18n-check.ts"]);
    } catch (e) {
      e.details = { ...e.details, counts, forbidden };
      throw e;
    }
    if (entries.length || forbidden) process.exitCode = 1;
    return { counts, forbidden, ok: !process.exitCode };
  }
  const files = [];
  for (let i = 0; i < entries.length; i += 250)
    files.push(save(`i18n-chunks/${i / 250 + 1}.json`, entries.slice(i, i + 250)));
  return { counts, files };
}
function graphql(query, variables = {}) {
  const result = gh(
    "api",
    "graphql",
    "-f",
    `query=${query}`,
    ...Object.entries(variables).flatMap(([k, v]) => ["-f", `${k}=${v}`]),
  );
  requireOk(!result.errors && result.data?.repository, "GraphQL failed");
  return result.data.repository;
}
const repository = 'repository(owner:"pingdotgg",name:"t3code")';
function prs(gateOnly, limit) {
  const decisions = json("docs/korean-fork/upstream-prs.json");
  const candidates = [];
  let cursor;
  do {
    const { pullRequests: p } = graphql(
      `query($cursor:String){${repository}{pullRequests(states:OPEN,first:100,after:$cursor,orderBy:{field:UPDATED_AT,direction:DESC}){
      pageInfo{hasNextPage endCursor} nodes{number title isDraft additions deletions updatedAt author{login} reactions{totalCount} comments{totalCount}}
    }}}`,
      cursor ? { cursor } : {},
    );
    for (const pr of p.nodes) {
      const decision = decisions[pr.number]?.decision;
      if (
        ["yes", "no", "merged-upstream"].includes(decision) ||
        pr.isDraft ||
        pr.additions + pr.deletions > 3000
      )
        continue;
      if (
        /\b(ios|iphone|ipad|ipados)\b/i.test(pr.title) &&
        !/\b(android|web|desktop|macos|windows|linux)\b/i.test(pr.title)
      )
        continue;
      if (gateOnly) return { candidates: true };
      candidates.push({
        ...pr,
        pending: decision === "pending",
        score: pr.reactions.totalCount * 3 + pr.comments.totalCount,
      });
    }
    cursor = p.pageInfo.hasNextPage ? p.pageInfo.endCursor : null;
  } while (cursor);
  if (gateOnly) {
    process.exitCode = 1;
    return { candidates: false };
  }
  candidates.sort((a, b) => b.score - a.score);
  const selected = [];
  let offset = 0;
  while (selected.length < limit && offset < candidates.length) {
    const need = Math.min(10, Math.max(limit - selected.length, 5));
    const batch = candidates.slice(offset, offset + need);
    offset += batch.length;
    const fields = batch
      .map(
        ({ number: n }) =>
          `p${n}:pullRequest(number:${n}){body files(first:100){nodes{path} pageInfo{hasNextPage endCursor}}}`,
      )
      .join("\n");
    const details = graphql(`{${repository}{${fields}}}`);
    for (const pr of batch) {
      const info = details[`p${pr.number}`];
      pr.body = info.body;
      pr.files = info.files.nodes.map((f) => f.path);
      let page = info.files.pageInfo;
      while (page.hasNextPage) {
        const next = graphql(
          `query($cursor:String!){${repository}{pullRequest(number:${pr.number}){files(first:100,after:$cursor){nodes{path} pageInfo{hasNextPage endCursor}}}}}`,
          { cursor: page.endCursor },
        ).pullRequest.files;
        pr.files.push(...next.nodes.map((f) => f.path));
        page = next.pageInfo;
      }
      if (!pr.files.length || !pr.files.every((f) => /(^|\/)ios\/|\.(swift|xcodeproj)$/i.test(f))) {
        selected.push(pr);
        if (selected.length >= limit) break;
      }
    }
  }
  return {
    file: save("pr-candidates.json", selected),
    total: candidates.length,
    top: selected.map(({ number, title, score, pending }) => ({ number, title, score, pending })),
  };
}
function dirs(prefix) {
  return Object.fromEntries(
    ["mac", "android", "linux", "darwin", "win", "linux-x64"].map((k) => [
      k,
      NodePath.resolve(`${prefix}-${k}`),
    ]),
  );
}
async function digest(file, algorithm) {
  requireOk(NodeFS.statSync(file).size > 0, `empty: ${file}`);
  const hash = NodeCrypto.createHash(algorithm);
  for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
  return hash.digest(algorithm === "sha512" ? "base64" : "hex");
}
function checksum(text, name) {
  const lines = text
    .trimEnd()
    .split(/\r?\n/)
    .map((s) => /^([\da-f]{64}) [ *](.+)$/i.exec(s));
  requireOk(lines.every(Boolean), "malformed SHA256SUMS");
  const matches = lines.filter((m) => m[2] === name);
  requireOk(matches.length === 1, `expected one checksum: ${name}`);
  return matches[0][1].toLowerCase();
}
async function artifacts(v, d, zipOnly = false) {
  const base = `T3-Code-Korean-${v}-`;
  for (const [dir, yml, primary, needBlockmap] of [
    [d.mac, "latest-mac.yml", "mac-arm64.zip", true],
    [d.win, "latest.yml", "win-x64.exe", true],
    [d["linux-x64"], "latest-linux.yml", "linux-x86_64.AppImage", false],
  ]) {
    const feed = read(NodePath.join(dir, yml)).replaceAll("\r", "");
    const field = (name) => {
      const m = [...feed.matchAll(new RegExp(`^${name}: +(.+)$`, "gm"))];
      requireOk(m.length === 1, `${yml}: ${name}`);
      return m[0][1].trim();
    };
    requireOk(field("version") === v && field("path") === base + primary, `${yml}: version/path`);
    const seen = new Set();
    for (const [, name, sha, sizeStr] of feed.matchAll(
      /^  - url: (.+)\n    sha512: (.+)(?:\n    size: (\d+))?$/gm,
    )) {
      requireOk(
        !seen.has(name) &&
          (name === base + primary || (dir === d.mac && name === base + "mac-arm64.dmg")),
        `${yml}: filename`,
      );
      seen.add(name);
      const targetPath = NodePath.join(dir, name);
      const stat = NodeFS.statSync(targetPath);
      if (sizeStr) requireOk(stat.size === Number(sizeStr), `${name}: size`);
      requireOk(
        (await digest(targetPath, "sha512")) === sha &&
          (name !== base + primary || field("sha512") === sha),
        `${name}: sha512`,
      );
      if (needBlockmap) {
        const bm = NodeFS.statSync(`${targetPath}.blockmap`);
        requireOk(bm.isFile() && bm.size > 0, `${name}.blockmap missing`);
      }
    }
    requireOk(
      seen.has(base + primary) && seen.size === (feed.match(/^\s*- url:/gm) ?? []).length,
      `${yml}: files`,
    );
    if (dir === d.mac && !zipOnly) {
      requireOk(seen.has(base + "mac-arm64.dmg"), `${yml}: missing dmg (pass --zip-only to skip)`);
    }
  }
  const apkPath = NodePath.join(d.android, base + "android-arm64.apk");
  const apk = NodeFS.statSync(apkPath);
  requireOk(apk.isFile() && apk.size > 1024 * 1024, "APK missing or too small");
  const hdr = Buffer.alloc(4);
  const fd = NodeFS.openSync(apkPath, "r");
  try {
    NodeFS.readSync(fd, hdr, 0, 4, 0);
  } finally {
    NodeFS.closeSync(fd);
  }
  requireOk(hdr.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), "APK invalid zip header");
  const sums = read(NodePath.join(d.darwin, "SHA256SUMS"));
  requireOk(sums.trim().split("\n").length === 2, "expected merged SHA256SUMS");
  for (const platform of ["linux", "darwin"]) {
    const name = `t3-${v}-${platform}-arm64.tar.gz`;
    requireOk(
      checksum(sums, name) === (await digest(NodePath.join(d[platform], name), "sha256")),
      `${name}: sha256`,
    );
  }
  return { version: v, zipOnly, ok: true };
}
function workflows(dryRun) {
  const list = api("actions/workflows")
    .flatMap((p) => p.workflows)
    .filter((w) => w.state === "active" && !NodePath.basename(w.path).startsWith("korean-desktop"));
  if (!dryRun)
    for (const w of list)
      exec("gh", [
        "api",
        "-X",
        "PUT",
        `repos/${fork}/actions/workflows/${w.id}/disable`,
        "--silent",
      ]);
  return { dryRun, workflows: list.map((w) => w.path) };
}

// A single Debian transaction checks the archive before touching the live server.
function phoneScript(v, name) {
  return `set -euo pipefail
cd /root/t3dl/${v}
sha256sum -c SHA256SUMS.linux
link=/root/.local/bin/t3
old=$(readlink "$link")
test -x "$link"
dest=/root/.t3/runtime/versions/${v}
mkdir "$dest"
tar -xzf ${name} -C "$dest" --strip-components=1 --no-same-owner
actual=$("$dest/t3" --version)
case "$actual" in
  't3 v${v}'|'t3 ${v}'|'${v}') ;;
  *) exit 1 ;;
esac
printf '%s\\n' "$old"`;
}
async function phone(v, dryRun) {
  const host = process.env.T3K_PHONE_HOST || "flip5";
  requireOk(/^[a-zA-Z0-9][\w.-]*$/.test(host), "invalid phone host");
  const name = `t3-${v}-linux-arm64.tar.gz`;
  const plan = { dryRun, host, version: v, name, checksum: "SHA256SUMS.linux", healthTimeout: 30 };
  if (dryRun) return plan;
  const local = NodeFS.mkdtempSync(NodePath.join(cache, "phone__del-tmp-"));
  exec(
    "gh",
    ["release", "download", `v${v}`, "-R", fork, "-p", name, "-p", "SHA256SUMS", "-D", local],
    { timeout: 300000 },
  );
  const sha = checksum(read(NodePath.join(local, "SHA256SUMS")), name);
  requireOk(
    (await digest(NodePath.join(local, name), "sha256")) === sha,
    "Linux checksum mismatch",
  );
  NodeFS.writeFileSync(NodePath.join(local, "SHA256SUMS.linux"), `${sha}  ${name}\n`);
  const opts = ["-oBatchMode=yes", "-oConnectTimeout=8"];
  const ssh = (script, timeout = 20000) =>
    exec("ssh", [...opts, host, "bash -s"], { input: script, timeout });
  const rootfs = "/data/data/com.termux/files/usr/var/lib/proot-distro/containers/debian/rootfs";
  const remote = `${rootfs}/root/t3dl/${v}`;
  ssh(`set -e\nmkdir -p ${rootfs}/root/t3dl\nmkdir ${remote}`);
  exec("scp", [...opts, name, "SHA256SUMS.linux", `${host}:${remote}/`], {
    cwd: local,
    timeout: 300000,
  });
  const old = ssh(
    `proot-distro login debian -- bash -s <<'DEBIAN'\n${phoneScript(v, name)}\nDEBIAN`,
    300000,
  )
    .split("\n")
    .at(-1);
  requireOk(
    /^\/root\/\.t3\/runtime\/versions\/[\w.-]+\/t3$/.test(old),
    "unexpected current symlink",
  );
  const oldVer = NodePath.basename(NodePath.dirname(old));
  const vRe = v.replaceAll(".", "[.]");
  const oldVerRe = oldVer.replaceAll(".", "[.]");
  // Run rollback on the phone, not on the Mac side of a fragile SSH connection.
  ssh(
    `set -euo pipefail
link=${rootfs}/root/.local/bin/t3
test "$(readlink "$link")" = '${old}'
health() { curl -fsS --max-time 2 http://127.0.0.1:3773/.well-known/t3/environment; }
label() { grep -oE '"label"[[:space:]]*:[[:space:]]*"[^"]+"' | head -1; }
expected=$(health | label)
test -n "$expected"
# Android blocks ss/netlink. Pin the runtime PID before inspecting its actual listening sockets.
server() {
  python -I - "$1" "$2" '${rootfs}' <<'PYTHON'
import ctypes, json, os, pathlib, select, signal, socket, sys
mode, version, root = sys.argv[1:]
data = pathlib.Path(root) / 'root/.t3/userdata'
state = json.loads((data / 'server-runtime.json').read_text())
pid = state['pid']
if type(pid) is not int or pid <= 1 or state['port'] != 3773 or state['serverVersion'] != version:
    sys.exit('unexpected server runtime')
libc = ctypes.CDLL(None, use_errno=True)
handle = libc.pidfd_open(pid, 0)
if handle < 0:
    sys.exit('cannot pin server process')
proc = pathlib.Path('/proc') / str(pid)
if os.readlink(proc / 'cwd') != root or (proc / 'cmdline').read_bytes().split(bytes(1))[:2] != [b'/root/.local/bin/t3', b'serve']:
    sys.exit('unexpected server cwd or arguments')
listener = database = False
for entry in (proc / 'fd').iterdir():
    try:
        target = os.readlink(entry)
    except FileNotFoundError:
        continue
    if target == str(data / 'statev2.sqlite'):
        database = True
    if not target.startswith('socket:'):
        continue
    fd = libc.pidfd_getfd(handle, int(entry.name), 0)
    if fd < 0:
        continue
    with socket.socket(fileno=fd) as sock:
        if sock.family in (socket.AF_INET, socket.AF_INET6) and sock.getsockopt(socket.SOL_SOCKET, socket.SO_ACCEPTCONN) and sock.getsockname()[1] == 3773:
            listener = True
if not listener or not database:
    sys.exit('server listener or database not verified')
if mode == 'stop':
    poll = select.poll()
    poll.register(handle, select.POLLIN)
    if libc.pidfd_send_signal(handle, signal.SIGTERM, None, 0) != 0 or not poll.poll(20000):
        sys.exit('server did not stop cleanly')
PYTHON
}
server check '${oldVer}'
start() { nohup sh "$HOME/start-t3.sh" </dev/null >>${remote}/startup.log 2>&1 & }
swap() { ln -s "$1" "$link.next.$$" && mv -Tf "$link.next.$$" "$link"; }
backup=${rootfs}/root/.t3/userdata.bak-${oldVer}-$(date +%Y%m%d%H%M%S)
backed_up=0
swapped=0
rollback() {
  trap - EXIT HUP INT TERM
  if [ "$swapped" = 1 ]; then
    if health >/dev/null 2>&1 || [ -e ${rootfs}/root/.t3/userdata/server-runtime.json ]; then
      server stop '${v}' || exit 1
    fi
    swap '${old}'
  fi
  if [ "$backed_up" = 1 ] && [ -d "$backup" ]; then
    mv ${rootfs}/root/.t3/userdata "${rootfs}/root/.t3/userdata.failed-${v}-$(date +%Y%m%d%H%M%S)" || :
    cp -a "$backup" ${rootfs}/root/.t3/userdata || :
  fi
  start
  rb_end=$((SECONDS+20))
  while (( SECONDS < rb_end )); do
    if body=$(health) && test "$(printf '%s' "$body" | label)" = "$expected" && printf '%s' "$body" | grep -Eq '"serverVersion"[[:space:]]*:[[:space:]]*"${oldVerRe}"'; then
      echo "rollback verified: ${oldVer}" >&2
      break
    fi
    sleep 1
  done
  exit 1
}
test ! -e "$backup"
server stop '${oldVer}'
trap rollback EXIT HUP INT TERM
cp -a ${rootfs}/root/.t3/userdata "$backup"
backed_up=1
swap '/root/.t3/runtime/versions/${v}/t3'
swapped=1
start
end=$((SECONDS+30))
while (( SECONDS < end )); do
  if body=$(health) && test "$(printf '%s' "$body" | label)" = "$expected" && printf '%s' "$body" | grep -Eq '"serverVersion"[[:space:]]*:[[:space:]]*"${vRe}"' && (( SECONDS <= end )); then
    server check '${v}'
    trap - EXIT HUP INT TERM; exit 0
  fi
  sleep 1
done
exit 1`,
    300000,
  );
  return { ...plan, old, local, remote };
}

async function main() {
  const allowed = {
    preflight: [],
    merge: ["tag"],
    check: ["tag"],
    version: ["tag"],
    prs: ["gate-check", "limit"],
    "i18n-extract": [],
    "i18n-verify": [],
    "build-dirs": ["version"],
    "verify-artifacts": ["version", "dir-prefix", "zip-only"],
    "disable-upstream-workflows": ["dry-run"],
    phone: ["version", "dry-run"],
    status: [],
    gate: [],
  };
  requireOk(Object.hasOwn(allowed, command), "invalid command");
  const { values: o } = NodeUtil.parseArgs({
    args,
    options: Object.fromEntries(
      allowed[command].map((k) => [
        k,
        { type: ["dry-run", "gate-check", "zip-only"].includes(k) ? "boolean" : "string" },
      ]),
    ),
  });
  const v = o.version,
    limit = Number(o.limit ?? 15);
  if (allowed[command].includes("version"))
    requireOk(/^\d+\.\d+\.\d+-ko\.\d+$/.test(v), "invalid --version");
  if (o.tag !== undefined) requireOk(nightly.test(o.tag), "invalid --tag");
  requireOk(Number.isSafeInteger(limit) && limit > 0 && limit <= 100, "invalid --limit");
  const stateFile = NodePath.join(cache, "state.json");
  switch (command) {
    case "gate":
      return gate();
    case "status":
      return NodeFS.existsSync(stateFile) ? json(stateFile) : {};
    case "preflight":
      return preflight();
    case "merge":
      return merge(o.tag ?? latest());
    case "check":
      return check(o.tag ?? latest());
    case "version":
      return { version: version(o.tag ?? latest()) };
    case "prs":
      return prs(o["gate-check"], limit);
    case "i18n-extract":
      return i18n(false);
    case "i18n-verify":
      return i18n(true);
    case "build-dirs":
      return dirs(`release-${v}`);
    case "verify-artifacts":
      return artifacts(v, dirs(o["dir-prefix"] ?? `release-${v}`), !!o["zip-only"]);
    case "disable-upstream-workflows":
      return workflows(!!o["dry-run"]);
    case "phone":
      return phone(v, !!o["dry-run"]);
  }
}
try {
  NodeFS.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const result = await main();
  if (result) print(result);
  if (result && command !== "status" && !args.includes("--gate-check")) {
    const { TAG, PREV, version, counts, conflicts, file, dryRun } = result;
    save("state.json", {
      at: now(),
      command,
      ok: !process.exitCode,
      TAG,
      PREV,
      version,
      counts,
      conflicts,
      file,
      dryRun,
    });
  }
} catch (e) {
  print({ error: e.message, ...e.details });
  process.exitCode = args.includes("--gate-check") ? 2 : 1;
  if (command !== "gate" && !args.includes("--gate-check")) {
    try {
      save("state.json", { at: now(), command, ok: false, log: e.details?.log });
    } catch {
      /* cache unavailable */
    }
  }
}
