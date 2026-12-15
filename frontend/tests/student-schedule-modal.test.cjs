const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { loadTypeScript } = require("./helpers/load-typescript.cjs");

const student = { id: 7, role: "FIELD_STAFF", full_name: "Student" };
const other = { id: 12, role: "FIELD_STAFF", full_name: "Other" };
const monday = new Date(2099, 0, 5);
const source = ts.transpileModule(fs.readFileSync(
  path.join(__dirname, "../src/components/student-schedule-modal.tsx"), "utf8"
), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText;

function mount() {
  const slots = [], effects = [], requests = [];
  let cursor;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], v => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useRef(initial) { return slots[cursor++] ||= { current: initial }; },
    useMemo(fn) { return fn(); },
    useEffect(fn) { effects.push(fn); },
  };
  const exports = {};
  vm.runInNewContext(source, { exports, setTimeout() {}, require(name) {
    if (name === "react") return react;
    if (name === "@/lib/api") return { api: { saveStudentWeekSchedule: async body => { requests.push(body); return []; } } };
    if (name.startsWith("@/lib/")) return loadTypeScript(name.replace("@/", "src/") + ".ts");
    return require(name);
  } });
  function nodes(tree) {
    if (Array.isArray(tree)) return tree.flatMap(nodes);
    return tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  }
  function render(props) {
    cursor = 0;
    const tree = exports.default({ isOpen: true, users: [other, student], initialDate: monday,
      currentUser: student, existingLeaves: [{ user_id: 7, status: "APPROVED", from_date: "2099-01-05",
        to_date: "2099-01-05", leave_type: "AFTERNOON", reason: "Đi học" }], onSaved() {}, ...props });
    effects.splice(0).forEach(fn => fn());
    return nodes(tree);
  }
  return { render, requests };
}

async function save(tree) {
  const button = tree.find(n => n.type === "button" && [n.props.children].flat().includes("Lưu đăng ký lịch tuần"));
  assert.equal(button.props.disabled, false);
  await button.props.onClick();
}

test("opening after account load reads the signed-in student's shifts and saves as self", async () => {
  const { render, requests } = mount();
  render({ isOpen: false, currentUser: null, users: [] });
  render({ initialUserId: 7 });
  await save(render({ initialUserId: 7 }));
  assert.equal(requests[0].user_id ?? student.id, student.id);
  assert.equal(requests[0].days[0].shift, "MORNING_ONLY");
});

test("staff and mid managers cannot submit another person's schedule from a calendar cell", async () => {
  for (const role of ["FIELD_STAFF", "MANAGER_MID"]) {
    const { render, requests } = mount();
    const props = { currentUser: { ...student, role }, initialUserId: other.id };
    render(props);
    const tree = render(props);
    assert.equal(tree.some(n => n.type === "select"), false);
    await save(tree);
    assert.equal(requests[0].user_id ?? student.id, student.id);
    assert.equal(requests[0].days[0].shift, "MORNING_ONLY");
  }
});

test("authorized managers retain the selected student when saving", async () => {
  for (const role of ["ADMIN", "DIRECTOR", "MANAGER"]) {
    const { render, requests } = mount();
    const props = { currentUser: { ...student, role }, initialUserId: other.id };
    render(props);
    const tree = render(props);
    assert.equal(tree.find(n => n.type === "select").props.value, other.id);
    await save(tree);
    assert.equal(requests[0].user_id, other.id);
  }
});
