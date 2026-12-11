const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const ts = require("typescript");
const { loadTypeScript } = require("./helpers/load-typescript.cjs");

function loadApi(status = 200) {
  const requests = [];
  const storage = new Map([["dylight_token", "synthetic-erp-jwt"]]);
  const location = { pathname: "/leave", search: "", href: "" };
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, "../src/lib/api.ts"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(compiled, {
    exports: module.exports,
    module,
    process,
    Headers,
    FormData,
    console,
    window: { location },
    localStorage: { getItem: (key) => storage.get(key) ?? null, removeItem: (key) => storage.delete(key) },
    sessionStorage: { getItem: () => null, removeItem() {}, clear() {} },
    require: (name) => (name === "./leave-links" ? loadTypeScript("src/lib/leave-links.ts") : require(name)),
    fetch: async (url, init) => {
      requests.push({
        url,
        method: init.method || "GET",
        body: init.body,
        auth: init.headers.get("Authorization"),
      });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => ({ id: 7, notified_count: 5 }),
      };
    },
  });
  return { api: module.exports.api, requests };
}

test("mergeDepartmentOptions deduplicates across API departments and user strings", () => {
  const { mergeDepartmentOptions } = loadTypeScript("src/lib/leave-announcements.ts");
  const merged = mergeDepartmentOptions(
    ["Phòng BIM", "Phòng AI"],
    [{ department: "phòng bim, Phòng Bản đồ" }, { department: null }],
    ["Preset Fallback"],
  );
  assert.deepEqual(merged, ["Phòng BIM", "Phòng AI", "Phòng Bản đồ"]);

  const fallback = mergeDepartmentOptions([], [], ["Phòng BIM", "Phòng AI"]);
  assert.deepEqual(fallback, ["Phòng BIM", "Phòng AI"]);
});

test("countTargetRecipients and countDepartmentMembers respect scope, active status, and exclusion", () => {
  const { countTargetRecipients, countDepartmentMembers } = loadTypeScript("src/lib/leave-announcements.ts");
  const users = [
    { id: 1, department: "Ban Giám đốc", is_active: true },
    { id: 2, department: "Phòng BIM", is_active: true },
    { id: 3, department: "Phòng AI, phòng BIM", is_active: true },
    { id: 4, department: "Phòng Bản đồ", is_active: true },
    { id: 5, department: "Phòng BIM", is_active: false },
  ];

  assert.equal(countTargetRecipients("COMPANY", [], users, 1), 3);
  assert.equal(countTargetRecipients("DEPARTMENTS", ["Phòng BIM"], users, 1), 2);
  assert.equal(countTargetRecipients("DEPARTMENTS", ["Phòng BIM", "Phòng Bản đồ"], users, 1), 3);
  assert.equal(countTargetRecipients("DEPARTMENTS", [], users, 1), 0);
  assert.equal(countDepartmentMembers("Phòng BIM", users, 1), 2);
});

test("announcement API methods hit expected endpoints with auth", async () => {
  const { api, requests } = loadApi(201);
  await api.leaveAnnouncements();
  await api.createLeaveAnnouncement({
    title: "Nghỉ lễ",
    from_date: "2026-04-30",
    to_date: "2026-05-01",
    leave_type: "FULL",
    target_scope: "DEPARTMENTS",
    departments: ["Phòng BIM"],
    note: "Ghi chú",
  });
  await api.deleteLeaveAnnouncement(7);

  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, "http://localhost:8000/api/v1/leave/announcements");
  assert.equal(requests[0].method, "GET");

  assert.equal(requests[1].url, "http://localhost:8000/api/v1/leave/announcements");
  assert.equal(requests[1].method, "POST");
  assert.deepEqual(JSON.parse(requests[1].body), {
    title: "Nghỉ lễ",
    from_date: "2026-04-30",
    to_date: "2026-05-01",
    leave_type: "FULL",
    target_scope: "DEPARTMENTS",
    departments: ["Phòng BIM"],
    note: "Ghi chú",
  });

  assert.equal(requests[2].url, "http://localhost:8000/api/v1/leave/announcements/7");
  assert.equal(requests[2].method, "DELETE");
});

test("formatAnnouncementSendResult reports ERP and Zalo delivery states accurately", () => {
  const { formatAnnouncementSendResult } = loadTypeScript("src/lib/leave-announcements.ts");
  assert.match(
    formatAnnouncementSendResult(12, { status: "sent" }),
    /12 nhân sự.*gửi thông báo vào nhóm Zalo/,
  );
  assert.match(
    formatAnnouncementSendResult(5, { status: "skipped", reason: "disabled" }),
    /Zalo đang tắt/,
  );
  assert.match(
    formatAnnouncementSendResult(5, { status: "skipped", reason: "group_not_configured" }),
    /Chưa cấu hình nhóm Zalo/,
  );
  assert.match(
    formatAnnouncementSendResult(5, { status: "failed", reason: "send_failed" }),
    /không gửi lại để tránh trùng/,
  );
  assert.equal(
    formatAnnouncementSendResult(0),
    "Đã đăng thông báo nghỉ phép chung trên ERP.",
  );
});

