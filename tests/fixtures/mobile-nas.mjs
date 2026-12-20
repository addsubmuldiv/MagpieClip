// Rust 测试的独立 NAS。设备、证书、口令、库都随临时目录删除。
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createService } from "../../server/http.mjs";
import { connect } from "../../server/client.mjs";
import { formatNote } from "../../src/core/clip-format.js";
const dir = process.argv[2];
const admin = (...args) =>
  execFileSync(process.execPath, ["server/admin.mjs", ...args], {
    env: { ...process.env, MAGPIE_DATA: dir },
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
execFileSync("sh", ["server/init.sh", dir, "127.0.0.1"], { stdio: "pipe" });
const { server } = createService(dir, { storageOnly: true });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = "https://127.0.0.1:" + server.address().port + "/library/";
const { ca, code } = JSON.parse(Buffer.from(admin("pair", "test").slice(4), "base64url"));
const device = JSON.parse(
  (await connect({ ca, address }).request("POST", "/v1/pair", JSON.stringify({ code }))).data,
);
admin("grant-admin", device.id);
const pc = connect({ ca, address, ...device }),
  password = randomUUID();
await pc.request(
  "POST",
  "/v1/account",
  JSON.stringify({ action: "password", currentPassword: "", password }),
);
await pc.request("POST", "/v1/admin", JSON.stringify({ action: "set-registration", mode: "30m" }));
const id = randomUUID();
await pc.request(
  "PUT",
  "clip-" + id + ".md",
  formatNote({ magpieId: id, title: "电脑摘录", body: "电脑原文", note: "", tags: "", source: "" }),
  { "If-None-Match": "*" },
);
console.log(JSON.stringify({ address, ca, password, id }));
process.stdin.resume();
process.stdin.on("end", () => process.exit());
