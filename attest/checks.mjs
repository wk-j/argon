// Runs one of the checks in blueprint.yaml and writes what it found to reports/:
//
//   node attest/checks.mjs CHECK
//
// It exits with 1 when something is wrong. Limits on numbers are in blueprint.yaml. What attest shows is in Thai.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const root = join(import.meta.dirname, "..");
const reports = join(import.meta.dirname, "reports");
const temp = mkdtempSync(join(tmpdir(), "argon-attest-"));
const atEnd = [() => rmSync(temp, { recursive: true, force: true, maxRetries: 5 })];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const cases = [];
const metrics = {};

/** Records whether test holds: it throws when not, and may return what is worth knowing. */
async function check(id, test) {
  try {
    cases.push({ id, status: "passed", message: String((await test()) ?? "") });
  } catch (error) {
    cases.push({ id, status: "failed", message: error.message.slice(0, 4000) });
  }
}

/** Runs a program in the repository and returns what it printed. */
function run(name, args, { mayFail = false } = {}) {
  const { status, stdout, stderr, error } = spawnSync(name, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  if (error) throw error;
  if (status !== 0 && !mayFail) throw new Error(`${name} ${args.join(" ")}: exit ${status}\n${(stderr + stdout).slice(-3000)}`);
  return stdout;
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** What checksums.txt says of each archive. */
const sumsOf = (text) => new Map(text.trim().split("\n").map((line) => line.split(/\s+/).reverse()));

/** Unpacks the Argon for this machine. */
function unpack(archive) {
  const dir = mkdtempSync(join(temp, "argon-"));
  run("tar", ["-xzf", archive, "-C", dir]);
  return join(dir, "argon");
}

const archiveName = `argon_${process.platform}_${process.arch === "x64" ? "amd64" : process.arch}.tar.gz`;

/** Builds Argon as it is released. */
function release() {
  run("make", ["cli"]);
  return { version: readFileSync(join(root, "dist/version.txt"), "utf8").trim(), bin: unpack(join(root, "dist", archiveName)) };
}

// ---- Code

async function tests() {
  await check("go vet", () => void run("go", ["vet", "./..."]));
  const printed = new Map();
  const failedIn = new Set();
  let skipped = 0;
  for (const line of run("go", ["test", "-race", "-count=1", "-json", "./..."], { mayFail: true }).split("\n")) {
    if (!line.startsWith("{")) continue;
    const { Action: action, Package: pkg, Test: test, Output: output, ImportPath: path } = JSON.parse(line);
    const id = test ? `${pkg}.${test}` : (pkg ?? path);
    if (output) printed.set(id, (printed.get(id) ?? "") + output);
    if (action === "skip" && test) skipped++;
    if (test && (action === "pass" || action === "fail")) cases.push({ id, status: `${action}ed`, message: action === "fail" ? printed.get(id)?.slice(-4000) : "" });
    if (action !== "fail") continue;
    if (test) failedIn.add(pkg);
    else if (!failedIn.has(pkg)) cases.push({ id, status: "failed", message: printed.get(id)?.slice(-4000) }); // it did not build, or crashed
  }
  metrics["tests.skipped"] = skipped;
}

async function builds() {
  const { version, bin } = release();
  const sums = sumsOf(readFileSync(join(root, "dist/checksums.txt"), "utf8"));
  for (const os of ["darwin", "linux"])
    for (const arch of ["amd64", "arm64"]) {
      const name = `argon_${os}_${arch}.tar.gz`;
      await check(name, () => assert.equal(sha256(readFileSync(join(root, "dist", name))), sums.get(name), "checksum ไม่ตรงกับใน checksums.txt"));
    }
  await check("ไฟล์ดาวน์โหลดเป็นเวอร์ชันนี้", () => {
    assert.match(run(bin, ["version"]), new RegExp(version.replaceAll(/[.+]/g, "\\$&")));
    return version;
  });
}

// ---- Web UI

/** How many requests the history holds to the endpoint whose list is scrolled. */
const many = 320;

/** Starts Argon with a history in which something of every kind happened. */
async function seeded() {
  let fixed = false;
  const api = createServer((request, response) => {
    const answer = (status, type, body) => response.writeHead(status, { "Content-Type": type }).end(body);
    if (request.url === "/v1/export") request.socket.destroy();
    else if (request.url === "/v1/search") answer(500, "text/html", '<h1 id="from-the-api">It broke</h1><script>document.title = "ran"</script>');
    else if (request.method === "POST" && !fixed) answer(500, "application/json", '{"error":"no stock"}');
    else answer(request.method === "POST" ? 201 : 200, "application/json", JSON.stringify({ path: request.url, ok: true }));
  });
  await new Promise((done) => api.listen(0, "127.0.0.1", done));
  atEnd.unshift(() => api.close());
  const host = `127.0.0.1:${api.address().port}`;

  const { bin } = release();
  const home = mkdtempSync(join(temp, "home-"));
  const options = { cwd: home, env: { PATH: process.env.PATH, HOME: home, ARGON_HOME: home } };
  const argon = async (exit, ...args) => {
    const code = await promisify(execFile)(bin, args, options).then(
      () => 0,
      (error) => error.code,
    );
    assert.equal(code, exit, `argon ${args.join(" ")}: exit ${code} แต่ควรเป็น ${exit}`);
  };
  writeFileSync(join(home, "argon.toml"), `project = "shop"\n[env.dev]\nhosts = ["${host}"]\nvars = { base = "http://${host}" }\n`);
  writeFileSync(
    join(home, "orders.hurl"),
    Array.from({ length: many }, (_, i) => `# order ${i + 1} can be read\nGET {{base}}/v1/orders/${i + 1}\nHTTP 200\n`).join("\n"),
  );
  const session = ["--session", "checkout"];
  await argon(1, "send", "POST", "{{base}}/v1/orders", ...session, "--why", "an order can be placed", "--body", '{"product":7}', "--expect", "201"); // 1
  fixed = true;
  await argon(0, "replay", "1", ...session); // 2
  await argon(1, "send", "GET", "{{base}}/v1/search", ...session, "--why", "products can be searched", "--expect", "200"); // 3
  await argon(3, "send", "GET", "{{base}}/v1/export", ...session, "--why", "orders can be exported"); // 4
  await argon(4, "send", "GET", "http://elsewhere.example.com/", ...session, "--why", "another host is refused"); // 5
  await argon(0, "run", "orders.hurl", ...session);
  await argon(0, "send", "GET", "{{base}}/v1/orders/1", "--session", "a look around", "--why", "the first order is there", "--expect", "200");

  const server = spawn(bin, ["serve", "--addr", "127.0.0.1:0"], { ...options, stdio: ["ignore", "ignore", "pipe"] });
  atEnd.unshift(() => stop(server));
  const [, url, token] = await printed(server, /(http:\/\/\S+)\/(#token=\S+)/);
  return { url, token };
}

/** Waits until a program prints what matches. */
function printed(program, pattern) {
  return new Promise((done, fail) => {
    let text = "";
    const timer = setTimeout(() => fail(new Error(`โปรแกรมไม่เริ่มทำงาน:\n${text}`)), 20_000);
    program.stderr.on("data", (more) => {
      const found = pattern.exec((text += more));
      if (!found) return;
      clearTimeout(timer);
      done(found);
    });
    program.on("error", fail);
  });
}

async function stop(program) {
  if (program.exitCode !== null || program.signalCode !== null) return;
  const ended = new Promise((done) => program.once("exit", done));
  program.kill();
  await ended;
}

/** Opens a page in Chrome. What goes wrong in it is added to errors. */
async function chrome() {
  const places = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"];
  const path = process.env.CHROME_BIN ?? places.find((place) => existsSync(place));
  assert(path, "ไม่พบ Chrome ในเครื่อง ให้ตั้ง CHROME_BIN เป็นที่อยู่ของ Chromium");
  const args = ["--headless=new", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${join(temp, "chrome")}`, "--window-size=1400,900", "about:blank"];
  const program = spawn(path, args, { stdio: ["ignore", "ignore", "pipe"] });
  atEnd.unshift(() => stop(program));
  const [, port] = await printed(program, /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/);
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(({ type }) => type === "page");
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => Object.assign(socket, { onopen: done, onerror: () => fail(new Error("Chrome ไม่ตอบ")) }));

  const errors = [];
  const waiting = new Map();
  let calls = 0;
  const call = (method, params = {}) =>
    new Promise((done, fail) => {
      waiting.set(++calls, { done, fail });
      socket.send(JSON.stringify({ id: calls, method, params }));
    });
  socket.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (id) {
      const { done, fail } = waiting.get(id);
      waiting.delete(id);
      error ? fail(new Error(error.message)) : done(result);
    } else if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    else if (method === "Runtime.consoleAPICalled" && params.type === "error") errors.push(params.args.map((a) => a.value ?? a.description).join(" "));
    else if (method === "Log.entryAdded" && params.entry.level === "error") errors.push(`${params.entry.text} ${params.entry.url ?? ""}`);
  };
  for (const domain of ["Page", "Runtime", "Log"]) await call(`${domain}.enable`);

  /** Runs a function in the page. */
  const inPage = async (f, ...args) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  /** Opens an address, and waits until the page shows a text. */
  const open = async (url, text) => {
    await call("Page.navigate", { url });
    const until = Date.now() + 10_000;
    let shown = "";
    while (Date.now() < until) {
      shown = await inPage(() => document.querySelector(".he-sheet, .alone")?.textContent ?? "").catch(() => ""); // it may just be loading
      if (shown.includes(text)) return shown;
      await sleep(50);
    }
    throw new Error(`ไม่พบ “${text}” ในหน้า สิ่งที่หน้าแสดง: ${shown.slice(0, 300) || "(ว่าง)"}`);
  };
  return { open, inPage, errors };
}

async function pages() {
  const { url, token } = await seeded();
  const { open, inPage, errors } = await chrome();
  await open(`${url}/${token}`, "can be");
  const all = {
    "Story ของ session": ["/session/1", "products can be searched"],
    "Timeline ของ session": ["/session/1?view=timeline", "Failure 1 of 4"],
    "Timeline ของ endpoint เดียว": ["/session/1?view=timeline&endpoint=POST%20%2Fv1%2Forders", "Failure 1 of 1"],
    "Endpoints ของ session": ["/session/1?view=endpoints", "/v1/orders/{id}"],
    "รายการ request ของ endpoint เดียว": ["/session/1?endpoint=GET%20%2Fv1%2Forders%2F%7Bid%7D", `Order ${many} can be read`],
    "หน้าโปรเจกต์": ["/project/shop", "products can be searched"],
    "Report ของโปรเจกต์": ["/project/shop?view=report", "products can be searched"],
    "Blind spots ของโปรเจกต์": ["/project/shop?view=gaps", "of question nobody asked"],
    "request ที่ไม่มีคำตอบ": ["/request/4", "orders can be exported"],
    "request ที่ถูกบล็อก": ["/request/5", "elsewhere.example.com"],
    "Turning point": ["/turn/2", "an order can be placed"],
    "เปรียบเทียบสอง request": ["/compare/1/2", "no stock"],
    "หน้า Live": ["/live", "products can be searched"],
  };
  for (const [name, [path, text]] of Object.entries(all))
    await check(name, async () => {
      errors.length = 0;
      await open(url + path, text);
      await sleep(200); // for what fails just after
      assert.deepEqual(errors, [], "มี error ในหน้า");
    });
  await check("แสดง body เป็นข้อความ ไม่ใช่ HTML", async () => {
    await open(`${url}/request/3`, '<h1 id="from-the-api">');
    assert.equal(await inPage(() => document.querySelector("#from-the-api")), null, "HTML จาก API กลายเป็นส่วนหนึ่งของหน้า");
    assert.notEqual(await inPage(() => document.title), "ran", "script จาก API ถูกรันในหน้า");
  });
}

async function scroll() {
  const { url, token } = await seeded();
  const { open, inPage } = await chrome();
  await open(`${url}/${token}`, "can be");
  await open(`${url}/session/1?endpoint=GET%20%2Fv1%2Forders%2F%7Bid%7D`, `{ "path"`).catch(() => {}); // the newest opens after the list is there
  const seen = await inPage(async (many) => {
    const frame = () => new Promise(requestAnimationFrame);
    const rows = document.querySelector(".he-folds").children;
    const page = document.documentElement;
    let height = page.scrollHeight;
    let count = rows.length;
    const found = { rows: 0, heightChanges: 0, unpainted: 0, frames: 0 };
    for (; found.frames < 900 && !(rows.length === many && scrollY + innerHeight >= page.scrollHeight - 1); found.frames++) {
      scrollBy(0, 80);
      await frame();
      // More requests may make the page longer. Nothing else may.
      if (rows.length === count && page.scrollHeight !== height) found.heightChanges++;
      height = page.scrollHeight;
      count = rows.length;
      // Chrome paints well ahead and Safari does not, so a row that Chrome leaves out anywhere is one that Safari shows too late.
      const left = [...rows].filter((row) => !row.firstElementChild.checkVisibility({ contentVisibilityAuto: true })).length;
      found.unpainted = Math.max(found.unpainted, left);
    }
    found.rows = rows.length;
    return found;
  }, many);
  metrics["scroll.height_changes"] = seen.heightChanges;
  metrics["scroll.unpainted_rows"] = seen.unpainted;
  await check("scroll ถึง request ครบทุกตัว", () => assert.equal(seen.rows, many, `โหลดมา ${seen.rows} จาก ${many} request`));
  await check("ความสูงของหน้าคงที่", () => assert.equal(seen.heightChanges, 0, `ความสูงเปลี่ยน ${seen.heightChanges} จาก ${seen.frames} เฟรม`));
  await check("ทุกแถวถูกวาดไว้ก่อนเลื่อนมาถึง", () => assert.equal(seen.unpainted, 0, `มี ${seen.unpainted} แถวที่ browser รอวาดจนกว่าจะเลื่อนมาใกล้`));
}

// ---- What is public

/** Names that AGENTS.md keeps out of the repository. A match is never printed. */
const secrets = {
  "ที่อยู่บน tailnet": [/[\w-]+(?:\.[\w-]+)*\.ts\.net/g, /^argon\.example\.ts\.net$/],
  "IP บน tailnet": [/\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/g, /^$/],
  อีเมล: [/[\w.%+-]+@(?:[\w-]+\.)+[a-z]{2,}\b/gi, /@(?:example\.com|users\.noreply\.github\.com)$/],
};

const privateIn = (text) => Object.keys(secrets).filter((kind) => text.match(secrets[kind][0])?.some((found) => !secrets[kind][1].test(found)));

async function nothingPrivate() {
  await check("ไฟล์ใน repository", () => {
    const found = [];
    for (const name of run("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0")) {
      if (!name || !existsSync(join(root, name))) continue;
      readFileSync(join(root, name), "utf8")
        .split("\n")
        .forEach((line, i) => found.push(...privateIn(`${name} ${line}`).map((kind) => `${name}:${i + 1}: ${kind}`)));
    }
    assert.equal(found.length, 0, found.join("\n"));
  });
  await check("git history", () => {
    const found = new Set();
    let commit;
    for (const line of run("git", ["log", "--all", "--patch", "--no-color", "--format=commit %H%n%an <%ae>%n%cn <%ce>%n%B"]).split("\n")) {
      commit = /^commit ([0-9a-f]{40})$/.exec(line)?.[1] ?? commit;
      for (const kind of privateIn(line)) found.add(`${commit.slice(0, 10)}: ${kind}`);
    }
    assert.equal(found.size, 0, [...found].join("\n"));
  });
  await check("key และ token ใน history", () => {
    const report = join(temp, "gitleaks.json");
    run("gitleaks", ["git", "--no-banner", "--redact", "--exit-code", "0", "--report-format", "json", "--report-path", report, "."]);
    const found = JSON.parse(readFileSync(report, "utf8")).map((leak) => `${leak.Commit.slice(0, 10)} ${leak.File}:${leak.StartLine}: ${leak.RuleID}`);
    assert.equal(found.length, 0, found.join("\n"));
  });
}

/** Known vulnerabilities, in what Argon is made of and in the image that runs. */
function vulnerabilities() {
  const scan = (...args) => JSON.parse(run("trivy", [...args, "--quiet", "--skip-version-check", "--format", "sarif"])).runs;
  const source = scan("fs", ".", "--scanners", "vuln,misconfig", "--skip-dirs", "web/node_modules", "--skip-dirs", "dist");
  const image = scan("image", "argon:latest", "--scanners", "vuln");
  const runs = [...source, ...image];
  writeFileSync(join(reports, "vulnerabilities.sarif"), JSON.stringify({ version: "2.1.0", runs }));
  console.log(`vulnerabilities: พบ ${runs.flatMap(({ results }) => results ?? []).length} รายการ รวมทุกระดับความรุนแรง`);
}

// ---- Speed

/** The median time that an agent waits for argon send, beyond what the API needs. */
async function speed() {
  const printed = run("go", ["test", "./cmd/argon", "-run", "^$", "-bench", "^BenchmarkSend$/^(local|tailnet)$/^get$", "-benchtime", "30x"]);
  for (const [where, title] of [["local", "เก็บประวัติในเครื่อง"], ["tailnet", "เก็บประวัติบน server ใน tailnet"]])
    await check(title, () => {
      const found = new RegExp(`BenchmarkSend/${where}/get\\S*\\s+\\d+\\s+([\\d.]+) ms\\s`).exec(printed);
      assert(found, `benchmark ไม่ได้แสดงเวลา:\n${printed}`);
      metrics[`send.${where}_ms`] = Number(found[1]);
      return `${found[1]} ms`;
    });
}

// ---- The server

/** What only the running server can show. It works on the machine that hosts it. */
async function deployed() {
  // The address is private, so it is only in the compose file.
  const compose = join(homedir(), "Containers/argon/docker-compose.yml");
  const url = /^ *- --tailnet=(\S+)/m.exec(readFileSync(compose, "utf8"))[1];
  const ask = (path, headers = {}) => fetch(url + path, { headers, signal: AbortSignal.timeout(30_000) });
  const fine = async (path, headers) => {
    const response = await ask(path, headers);
    assert.equal(response.status, 200, `${path}: ${response.status}`);
    return response;
  };
  const { version } = release();

  await check("commit โค้ดครบแล้ว", () => {
    const changed = run("git", ["status", "--porcelain", "--", "cmd", "internal", "web", "scripts", "Dockerfile", "go.mod", "go.sum"]);
    assert.equal(changed, "", `ยังไม่ได้ commit:\n${changed}`);
  });
  await check("server รันเวอร์ชันนี้", async () => {
    const running = (await (await fine("/api/info")).json()).version;
    assert.equal(running, version, `server รัน ${running} แต่โค้ดนี้คือ ${version} ต้อง make deploy`);
    return version;
  });
  await check("เปิดหน้าเว็บได้", async () => {
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(await (await fine("/")).text());
    assert(script, "หน้าเว็บไม่มี script");
    await fine(script[1]);
  });
  await check("ติดตั้ง CLI จาก server ได้", async () => {
    await fine("/install.sh");
    const sums = sumsOf(await (await fine("/cli/checksums.txt")).text());
    assert.equal(sums.size, 4, "มีไฟล์ไม่ครบ 4 ระบบ");
    for (const [name, sum] of sums) {
      const archive = Buffer.from(await (await fine(`/cli/${name}`)).arrayBuffer());
      assert.equal(sha256(archive), sum, `${name} เสียหาย`);
      writeFileSync(join(temp, name), archive);
    }
    assert(run(unpack(join(temp, archiveName)), ["version"]).includes(version), "ไฟล์ดาวน์โหลดเป็นเวอร์ชันอื่น");
  });
  await check("ปลอมเป็นคนอื่นไม่ได้", async () => {
    const name = "someone-else@example.com";
    assert.notEqual((await (await fine("/api/info", { "Tailscale-User-Login": name })).json()).user, name, "server เชื่อ header ที่ผู้เรียกส่งมาเอง");
  });
  await check("ปฏิเสธ request จากเว็บอื่น", async () => {
    const { status } = await ask("/api/sessions", { Origin: "https://elsewhere.example.com" });
    assert.equal(status, 403, `server ตอบ ${status} แต่ควรเป็น 403`);
  });
  await check("เข้าถึงได้ผ่าน Tailscale เท่านั้น", () => {
    const [{ NetworkSettings: network }] = JSON.parse(run("docker", ["inspect", "argon"]));
    assert.deepEqual(Object.values(network.Ports).filter(Boolean), [], "container เปิด port บนเครื่อง host");
    const near = Object.keys(network.Networks).flatMap((name) => Object.values(JSON.parse(run("docker", ["network", "inspect", name]))[0].Containers).map((c) => c.Name));
    assert.deepEqual(near.sort(), ["argon", "argon-tailscale"], "มี container อื่นอยู่ใน network เดียวกัน");
  });
}

// ----

const checks = { tests, builds, pages, scroll, private: nothingPrivate, vulnerabilities, speed, deployed };
const name = process.argv[2];
if (!checks[name]) {
  console.error(`usage: node attest/checks.mjs ${Object.keys(checks).join("|")}`);
  process.exit(2);
}
mkdirSync(reports, { recursive: true });
for (const old of readdirSync(reports)) if (old.startsWith(`${name}.`)) rmSync(join(reports, old));
try {
  await checks[name]();
} catch (error) {
  cases.push({ id: name, status: "failed", message: error.message }); // it could not even be tried
} finally {
  for (const end of atEnd) await end();
}
const failed = cases.filter(({ status }) => status === "failed");
if (cases.length > 0) {
  const counts = { "checks.total": cases.length, "checks.failed": failed.length };
  writeFileSync(join(reports, `${name}.json`), JSON.stringify({ schema: "attest.report/v1", metrics: { ...counts, ...metrics }, findings: cases }, null, 2));
}
for (const { id, message } of failed) console.error(`✗ ${id}\n  ${message?.replaceAll("\n", "\n  ")}`);
if (cases.length > 0) console.log(`${name}: ผ่าน ${cases.length - failed.length} ข้อ ไม่ผ่าน ${failed.length} ข้อ`, metrics);
process.exitCode = failed.length > 0 ? 1 : 0;
