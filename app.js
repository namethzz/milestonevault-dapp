import { config } from "./config.js";

const $ = (id) => document.getElementById(id);
const { ethers } = window;
const abi = [
  "function projectCount() view returns (uint256)",
  "function getProject(uint256) view returns (tuple(address creator,uint8 category,uint8 current,uint32 backers,uint32 submitSeconds,uint32 voteSeconds,uint64 fundingEnd,uint64 submitDeadline,uint128 goal,uint128 raised,uint128 released,uint128 refunded,string title,string summary))",
  "function getMilestones(uint256) view returns (tuple(string title,string deliverable,uint16 shareBps,uint128 amount,uint64 paidAt)[])",
  "function getSubmissions(uint256,uint256) view returns (tuple(string evidence,uint64 submittedAt,uint64 voteEnd,uint128 yes,uint128 no)[])",
  "function getLedger(uint256,uint256,uint256) view returns (tuple(uint8 kind,uint8 milestone,address account,uint128 amount,uint128 balanceAfter,uint64 time)[])",
  "function ledgerLength(uint256) view returns (uint256)",
  "function statusOf(uint256) view returns (uint8)",
  "function contributionOf(uint256,address) view returns (uint128)",
  "function refundableOf(uint256,address) view returns (uint128)",
  "function hasRefunded(uint256,address) view returns (bool)",
  "function hasVoted(uint256,uint256,uint256,address) view returns (bool)",
  "function createProject(tuple(string title,string summary,uint8 category,uint128 goal,uint32 fundingSeconds,uint32 submitSeconds,uint32 voteSeconds),tuple(string title,string deliverable,uint16 shareBps)[]) returns (uint256)",
  "function contribute(uint256) payable",
  "function submitEvidence(uint256,string)",
  "function vote(uint256,uint8,uint8,bool)",
  "function claimRefund(uint256)",
  "event ProjectCreated(uint256 indexed id,address indexed creator,uint128 goal)",
  "error UnknownProject()", "error InvalidInput(string field)", "error WrongStatus()", "error NotCreator()",
  "error CreatorNotAllowed()", "error ExceedsRemaining()", "error VotingOpen()", "error VotingClosed()",
  "error StaleRound()", "error NoVotingPower()", "error AlreadyVoted()", "error NothingToRefund()",
  "error TransferFailed()", "error Reentrancy()"
];
const reasons = {
  UnknownProject: "ไม่พบโครงการนี้", InvalidInput: "ข้อมูลไม่ถูกต้อง", WrongStatus: "สถานะโครงการเปลี่ยนแล้ว ทำรายการนี้ไม่ได้",
  NotCreator: "เฉพาะเจ้าของโครงการ", CreatorNotAllowed: "เจ้าของโครงการสนับสนุนโครงการตัวเองไม่ได้", ExceedsRemaining: "จำนวนเงินเกินยอดที่ยังขาด",
  VotingOpen: "รอบโหวตก่อนหน้ายังไม่ปิด", VotingClosed: "ปิดโหวตแล้ว", StaleRound: "รอบโหวตเปลี่ยนแล้ว กรุณาตรวจหลักฐานล่าสุด",
  NoVotingPower: "บัญชีนี้ไม่ได้สนับสนุนโครงการ", AlreadyVoted: "บัญชีนี้โหวตรอบนี้แล้ว", NothingToRefund: "ไม่มียอดที่ขอคืนได้",
  TransferFailed: "โอน ETH ไม่สำเร็จ"
};
const statusNames = ["เปิดรับทุน", "ระดมทุนไม่สำเร็จ", "กำลังดำเนินงาน", "ไม่ผ่านระยะงาน", "สำเร็จครบทุกระยะ"];
const categories = ["อุปกรณ์ IoT", "ระบบ AI", "โซลูชันเพื่อสังคม", "อื่น ๆ"];
const chainHex = "0x" + config.chainId.toString(16);
const view = $("view");
let account, reading, busy = false, renderId = 0;
const filter = { text: "", category: "", status: "" };

/* ---------- ตัวช่วย ---------- */
// สร้าง DOM ด้วย text node เสมอ ข้อความจากบล็อกเชนจึงไม่ถูกตีความเป็น HTML
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list") node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const eth = (wei) => ethers.formatEther(wei) + " ETH";
const percent = (part, whole) => whole ? Number(part * 10000n / whole) / 100 : 0;
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const when = (s) => new Date(Number(s) * 1000).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
const now = () => Math.floor(Date.now() / 1000);
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();
const stat = (name, value) => h("div", { className: "stat" }, h("span", {}, name), h("strong", {}, value));
const badge = (status) => h("span", { className: "badge s" + status }, statusNames[status]);
const addressLink = (a) => h("a", { className: "mono", href: `${config.explorer}/address/${a}`, target: "_blank", rel: "noopener", title: a }, short(a));
const meter = (value, label) => h("div", { className: "meter", role: "img", "aria-label": `${label} ${value}%` }, h("i", { style: `width:${value}%` }));

function remaining(deadline) {
  let s = Math.max(0, Number(deadline) - now());
  if (!s) return "หมดเวลา";
  const d = Math.floor(s / 86400), hr = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  if (d) return `${d} วัน ${hr} ชม.`;
  if (hr) return `${hr} ชม. ${m} นาที`;
  return `${m} นาที ${s % 60} วินาที`;
}
const countdown = (deadline) => h("span", { className: "mono", "data-deadline": String(deadline) }, remaining(deadline));

function notify(text, error = false) {
  const box = $("notice");
  box.textContent = text;
  box.hidden = !text;
  box.classList.toggle("error", error);
}
function explain(error) {
  if (error.code === 4001 || error.code === "ACTION_REJECTED") return "ยกเลิกรายการใน MetaMask";
  if (error.code === "INSUFFICIENT_FUNDS") return "Sepolia ETH ไม่พอสำหรับยอดโอนและค่า gas";
  return reasons[error.revert?.name] || error.reason || error.shortMessage || error.message || "ทำรายการไม่สำเร็จ";
}

/* ---------- อ่านข้อมูล ---------- */
async function openReader() {
  const providers = config.rpc.map((url) => new ethers.JsonRpcProvider(url, config.chainId, { staticNetwork: true }));
  if (window.ethereum && await window.ethereum.request({ method: "eth_chainId" }).catch(() => "") === chainHex) {
    providers.unshift(new ethers.BrowserProvider(window.ethereum));
  }
  return Promise.any(providers.map(async (provider) => {
    if (await provider.getCode(config.address) === "0x") throw new Error("no code");
    return new ethers.Contract(config.address, abi, provider);
  })).catch(() => { throw new Error("อ่าน Smart Contract บน Sepolia ไม่สำเร็จ ตรวจ Address ใน config.js แล้วกดโหลดหน้าใหม่"); });
}
function contractReader() {
  reading ??= openReader().catch((e) => { reading = undefined; throw e; });
  return reading;
}
async function loadProjects(c) {
  const count = Number(await c.projectCount());
  return Promise.all(Array.from({ length: count }, async (_, i) => {
    const id = count - i;
    const [p, status] = await Promise.all([c.getProject(id), c.statusOf(id)]);
    return { id, p, status: Number(status) };
  }));
}
async function loadLedger(c, id) {
  const length = Number(await c.ledgerLength(id));
  const pages = [];
  for (let offset = 0; offset < length; offset += 100) pages.push(c.getLedger(id, offset, 100));
  return (await Promise.all(pages)).flatMap((page) => [...page]);
}

/* ---------- กระเป๋าและธุรกรรม ---------- */
function setAccount(value) {
  account = value;
  $("wallet").textContent = account ? `${short(account)} · ออก` : "เชื่อมต่อ MetaMask";
  if (location.hash !== "#/new") void render();
}
async function connect() {
  if (!window.ethereum) throw new Error("กรุณาเปิดในเบราว์เซอร์ที่ติดตั้ง MetaMask");
  const [first] = await window.ethereum.request({ method: "eth_requestAccounts" });
  setAccount(first);
  return first;
}
async function send(call, after) {
  if (busy) return notify("มีรายการที่กำลังดำเนินการอยู่");
  busy = true;
  try {
    if (!config.address) throw new Error("ยังไม่ได้ใส่ Contract Address ใน config.js");
    const from = account ?? await connect();
    if (await window.ethereum.request({ method: "eth_chainId" }) !== chainHex) {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] });
    }
    const signer = await new ethers.BrowserProvider(window.ethereum).getSigner(from);
    const c = new ethers.Contract(config.address, abi, signer);
    const [method, args, overrides = {}] = call;
    notify("ตรวจรายละเอียดแล้วกดยืนยันใน MetaMask");
    const estimate = await c[method].estimateGas(...args, overrides);
    // เผื่อ gas: เวลาของบล็อกตอนประเมินกับตอนทำจริงต่างกัน ทำให้ต้นทุนการเขียนข้อมูลเปลี่ยนได้
    const tx = await c[method](...args, { ...overrides, gasLimit: estimate * 130n / 100n + 40000n });
    notify("รอการยืนยันบน Sepolia: " + tx.hash);
    const receipt = await tx.wait();
    notify("บันทึกลงบล็อกเชนแล้ว");
    if (after) after(receipt, c); else await render();
  } catch (error) {
    notify(explain(error), true);
  } finally {
    busy = false;
  }
}

/* ---------- ส่วนประกอบ ---------- */
function projectRow({ id, p, status }, note) {
  const funded = percent(p.raised, p.goal);
  return h("a", { className: "row", href: "#/project/" + id },
    h("div", {}, badge(status), h("h3", {}, p.title), h("p", { className: "muted" }, `#${id} · ${categories[Number(p.category)]} · ผู้สนับสนุน ${p.backers} ราย`)),
    h("div", {}, meter(funded, "ระดมทุนแล้ว"), h("p", { className: "mono" }, `${ethers.formatEther(p.raised)} / ${eth(p.goal)}`)),
    h("div", { className: "muted" }, note ?? (status === 0 ? ["เหลือ ", countdown(p.fundingEnd)] : `ระดมทุนได้ ${funded}%`)));
}

function ledgerTable(rows, showProject) {
  if (!rows.length) return h("p", { className: "muted" }, "ยังไม่มีรายการเงินเข้า–ออก");
  const heads = ["เวลาไทย", ...(showProject ? ["โครงการ"] : []), "รายการ", "Wallet", "เงินเข้า", "เงินออก", "คงเหลือของโครงการ"];
  return h("div", { className: "table" }, h("table", {},
    h("thead", {}, h("tr", {}, heads.map((t) => h("th", { scope: "col" }, t)))),
    h("tbody", {}, rows.map(({ e, id }) => {
      const kind = Number(e.kind);
      const label = ["สนับสนุนเงินทุน", `จ่ายระยะที่ ${Number(e.milestone) + 1}`, "คืนเงิน"][kind];
      return h("tr", {},
        h("td", {}, when(e.time)),
        showProject && h("td", {}, h("a", { href: "#/project/" + id }, "#" + id)),
        h("td", {}, label), h("td", {}, addressLink(e.account)),
        h("td", { className: "mono in" }, kind === 0 ? "+" + eth(e.amount) : "–"),
        h("td", { className: "mono out" }, kind !== 0 ? "−" + eth(e.amount) : "–"),
        h("td", { className: "mono" }, eth(e.balanceAfter)));
    }))));
}

// ระยะเวลาและขั้นตอนของระยะงานปัจจุบัน (ใช้กฎเดียวกับ statusOf ใน contract)
function stage(p, status, rounds) {
  if (status !== 2) return null;
  const last = rounds.at(-1);
  if (!last) return { name: "evidence", label: "รอเจ้าของโครงการส่งหลักฐาน", deadline: p.submitDeadline };
  if (now() < Number(last.voteEnd)) return { name: "voting", label: "กำลังเปิดโหวต", deadline: last.voteEnd };
  return { name: "evidence", label: "รอหลักฐานฉบับแก้ไข (โอกาสสุดท้าย)", deadline: last.voteEnd + p.submitSeconds };
}

/* ---------- หน้า: สำรวจ ---------- */
async function explorePage() {
  const list = await loadProjects(await contractReader());
  const sum = (key) => list.reduce((total, x) => total + x.p[key], 0n);
  const rows = h("div", { className: "rows" });
  const apply = () => {
    const shown = list.filter((x) => x.p.title.toLowerCase().includes(filter.text.toLowerCase())
      && (filter.category === "" || Number(x.p.category) === Number(filter.category))
      && (filter.status === "" || x.status === Number(filter.status)));
    rows.replaceChildren(...(shown.length ? shown.map((x) => projectRow(x))
      : [h("p", { className: "muted" }, list.length ? "ไม่พบโครงการตามตัวกรอง" : "ยังไม่มีโครงการ เริ่มจากเมนู “เปิดโครงการใหม่”")]));
  };
  const select = (key, label, names) => {
    const node = h("select", { "aria-label": label, onchange: (e) => { filter[key] = e.target.value; apply(); } },
      h("option", { value: "" }, label), names.map((n, i) => h("option", { value: String(i) }, n)));
    node.value = filter[key];
    return node;
  };
  apply();
  return [
    h("h1", {}, "เงินทุนปลดล็อกเมื่องานคืบหน้า"),
    h("p", { className: "muted" }, "ETH ถูกพักไว้ใน Smart Contract และจ่ายทีละระยะเมื่อผู้สนับสนุนเสียงข้างมากเห็นชอบ"),
    h("div", { className: "stats" }, stat("ระดมทุนสะสม", eth(sum("raised"))), stat("จ่ายตามผลงาน", eth(sum("released"))),
      stat("คืนผู้สนับสนุน", eth(sum("refunded"))), stat("ยังอยู่ในตู้นิรภัย", eth(sum("raised") - sum("released") - sum("refunded")))),
    h("div", { className: "filters" },
      h("input", { type: "search", placeholder: "ค้นหาชื่อโครงการ", "aria-label": "ค้นหาชื่อโครงการ", value: filter.text, oninput: (e) => { filter.text = e.target.value; apply(); } }),
      select("category", "ทุกหมวดหมู่", categories), select("status", "ทุกสถานะ", statusNames)),
    rows
  ];
}

/* ---------- หน้า: รายละเอียดโครงการ ---------- */
async function projectPage(id) {
  const c = await contractReader();
  const [p, rawStatus, plan, entries] = await Promise.all([c.getProject(id), c.statusOf(id), c.getMilestones(id), loadLedger(c, id)]);
  const status = Number(rawStatus), current = Number(p.current);
  const history = await Promise.all(plan.map((_, i) => c.getSubmissions(id, i)));
  const rounds = history[current] ?? [];
  const step = stage(p, status, rounds);
  const failed = status === 1 || status === 3;

  const vault = h("div", { className: "vault", role: "img", "aria-label": `งบ ${plan.length} ระยะ จ่ายแล้ว ${percent(p.released, p.goal)}%` },
    plan.map((m, i) => h("div", {
      className: m.paidAt ? "paid" : failed ? "back" : status === 2 && i === current ? "now" : "",
      style: `flex:${m.shareBps} 1 0`, title: `${m.title} ${eth(m.amount)}`
    }, `${Number(m.shareBps) / 100}%`)));

  const timeline = h("ol", { className: "timeline" }, plan.map((m, i) => {
    const state = m.paidAt ? `จ่ายแล้วเมื่อ ${when(m.paidAt)}` : failed ? "ยกเลิก ไม่มีการจ่าย" : i === current && step ? step.label : "ล็อกอยู่";
    return h("li", { "data-n": String(i + 1), className: m.paidAt ? "paid" : i === current && status === 2 ? "now" : "" },
      h("div", { className: "panel" },
        h("h3", { className: "break" }, m.title), h("p", { className: "break" }, m.deliverable),
        h("p", {}, h("span", { className: "mono" }, eth(m.amount)), ` · ${state}`),
        history[i].map((s, r) => {
          const open = status === 2 && i === current && now() < Number(s.voteEnd);
          const result = s.yes > p.raised / 2n ? "ผ่าน" : open ? "กำลังโหวต" : "ไม่ผ่าน";
          const evidence = /^https?:\/\/\S+$/i.test(s.evidence)
            ? h("a", { href: s.evidence, target: "_blank", rel: "noopener noreferrer" }, s.evidence) : s.evidence;
          return h("div", { className: "round" },
            h("p", { className: "break" }, h("strong", {}, `หลักฐานรอบ ${r + 1} (${result}): `), evidence),
            h("div", { className: "tally" }, h("i", { style: `width:${percent(s.yes, p.raised)}%` }), h("b", { style: `width:${percent(s.no, p.raised)}%` })),
            h("p", { className: "muted" }, `เห็นชอบ ${percent(s.yes, p.raised)}% · คัดค้าน ${percent(s.no, p.raised)}% · ต้องเกิน 50% · ส่งเมื่อ ${when(s.submittedAt)}`));
        })));
  }));

  return [
    h("a", { href: "#/" }, "← โครงการทั้งหมด"),
    h("p", {}, badge(status), " ", categories[Number(p.category)]),
    h("h1", { className: "break" }, p.title), h("p", { className: "break" }, p.summary),
    h("p", { className: "muted" }, "เจ้าของโครงการ ", addressLink(p.creator), ` · ปิดรับทุน ${when(p.fundingEnd)}`),
    h("div", { className: "stats" }, stat("ยอดสะสม / เป้าหมาย", `${ethers.formatEther(p.raised)} / ${eth(p.goal)}`),
      stat("จ่ายแล้ว", eth(p.released)), stat("คืนแล้ว", eth(p.refunded)), stat("คงเหลือในสัญญา", eth(p.raised - p.released - p.refunded))),
    h("h2", {}, "ตู้นิรภัยเงินทุน"), meter(percent(p.raised, p.goal), "ระดมทุนแล้ว"), vault,
    h("p", { className: "muted" }, "สีเขียว = จ่ายแล้ว · สีเหลือง = ระยะปัจจุบัน · สีเทา = ล็อก · ลายแดง = เปิดให้คืนเงิน"),
    await actionPanel(c, id, p, status, step, rounds),
    h("h2", {}, "ระยะงานและหลักฐาน"), timeline,
    h("h2", {}, "ประวัติเงินเข้า–ออก"), ledgerTable(entries.map((e) => ({ e, id })).reverse(), false)
  ];
}

async function actionPanel(c, id, p, status, step, rounds) {
  const panel = h("section", { className: "panel action", "aria-label": "รายการที่ทำได้" });
  const add = (...nodes) => panel.append(...nodes);
  if (status === 0) add(h("h3", {}, "เปิดรับทุน · เหลือ ", countdown(p.fundingEnd)));
  else if (step) add(h("h3", {}, `${step.label} · เหลือ `, countdown(step.deadline)));
  else add(h("h3", {}, statusNames[status]));

  if (!account) {
    add(h("button", { className: "primary", onclick: () => connect().catch((e) => notify(explain(e), true)) }, "เชื่อมต่อ MetaMask เพื่อทำรายการ"));
    return panel;
  }
  const owner = same(account, p.creator);
  const [mine, refund, claimed] = await Promise.all([c.contributionOf(id, account), c.refundableOf(id, account), c.hasRefunded(id, account)]);
  if (mine) add(h("p", {}, `คุณสนับสนุน ${eth(mine)} (น้ำหนักเสียง ${percent(mine, p.raised)}%${status === 0 ? " ของยอดขณะนี้" : ""})`));

  const form = (label, input, text, onValue) => h("form", { onsubmit: (e) => {
    e.preventDefault();
    try { onValue(input.value.trim()); } catch (error) { notify(explain(error), true); }
  } }, h("label", {}, label, input), h("p", {}, h("button", { className: "primary" }, text)));

  if (status === 0 && !owner) {
    const gap = p.goal - p.raised;
    const input = h("input", { required: true, inputMode: "decimal", placeholder: "ไม่เกิน " + ethers.formatEther(gap) });
    add(form("จำนวน ETH ที่ต้องการสนับสนุน", input, "สนับสนุนโครงการ", (value) => send(["contribute", [id], { value: parseAmount(value) }])));
  }
  if (step?.name === "evidence" && owner) {
    const input = h("textarea", { required: true, rows: 3, maxLength: 400, placeholder: "URL ผลงาน รายงาน หรือคำอธิบาย" });
    add(form("หลักฐานความสำเร็จของระยะนี้", input, "ส่งหลักฐานเพื่อขอเบิก", (value) => {
      if (!value) throw new Error("กรุณากรอกหลักฐาน");
      send(["submitEvidence", [id, value]]);
    }));
  }
  if (step?.name === "voting" && mine) {
    if (await c.hasVoted(id, p.current, rounds.length, account)) add(h("p", { className: "muted" }, "คุณลงคะแนนรอบนี้แล้ว"));
    else {
      const cast = (support) => send(["vote", [id, p.current, rounds.length, support]]);
      add(h("p", { className: "muted" }, "อ่านหลักฐานด้านล่างก่อนโหวต ถ้าเสียงเห็นชอบเกิน 50% เงินของระยะนี้จะถูกโอนทันทีในธุรกรรมเดียวกัน"),
        h("div", { className: "buttons" }, h("button", { className: "primary", onclick: () => cast(true) }, "เห็นชอบให้จ่าย"),
          h("button", { className: "danger", onclick: () => cast(false) }, "คัดค้าน")));
    }
  }
  if (refund) add(h("button", { className: "primary", onclick: () => send(["claimRefund", [id]]) }, `ขอรับเงินคืน ${eth(refund)}`));
  if (claimed) add(h("p", { className: "muted" }, "บัญชีนี้รับเงินคืนแล้ว"));
  if (panel.children.length === 1) add(h("p", { className: "muted" }, "ตอนนี้ยังไม่มีรายการที่บัญชีนี้ต้องทำ"));
  return panel;
}

function parseAmount(text) {
  if (!/^\d+(\.\d{1,18})?$/.test(text)) throw new Error("กรอกจำนวน ETH เป็นตัวเลข ทศนิยมไม่เกิน 18 ตำแหน่ง");
  const value = ethers.parseEther(text);
  if (value <= 0n) throw new Error("จำนวน ETH ต้องมากกว่า 0");
  return value;
}

/* ---------- หน้า: สร้างโครงการ ---------- */
function newPage() {
  const input = (name, extra = {}) => h("input", { name, required: true, ...extra });
  const steps = h("div", {});
  const summary = h("p", { role: "status" });
  const goal = input("goal", { inputMode: "decimal", placeholder: "เช่น 0.001" });
  const shareToBps = (text) => /^\d{1,3}(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) : 0;
  const update = () => {
    const shares = [...steps.querySelectorAll('[name="share"]')].map((n) => shareToBps(n.value));
    const total = shares.reduce((a, b) => a + b, 0);
    let amounts = "";
    try {
      const wei = parseAmount(goal.value.trim());
      let used = 0n;
      amounts = " · งบต่อระยะ: " + shares.map((s, i) => {
        const amount = total === 10000 && i === shares.length - 1 ? wei - used : wei * BigInt(s) / 10000n;
        used += amount;
        return `ระยะ ${i + 1} = ${eth(amount)}`;
      }).join(", ");
    } catch { /* ยังกรอกเป้าหมายไม่ครบ */ }
    summary.textContent = `สัดส่วนรวม ${total / 100}% (ต้องเท่ากับ 100%)${amounts}`;
    add.disabled = shares.length >= 8;
    steps.querySelectorAll("button").forEach((b) => { b.disabled = shares.length === 1; });
  };
  const addStep = (share = "") => {
    const row = h("div", { className: "panel step" },
      h("label", {}, "ชื่อระยะงาน", input("stepTitle", { maxLength: 80 })),
      h("label", {}, "สัดส่วน (%)", input("share", { inputMode: "decimal", value: share })),
      h("button", { type: "button", onclick: () => { row.remove(); update(); } }, "ลบ"),
      h("label", {}, "สิ่งที่ต้องส่งมอบ", input("deliverable", { maxLength: 400 })));
    steps.append(row);
  };
  const add = h("button", { type: "button", onclick: () => { addStep(); update(); } }, "+ เพิ่มระยะงาน");
  const duration = (label, name, value) => h("label", {}, label, input(name, { type: "number", min: 1, max: 525600, value }));

  const form = h("form", { oninput: update, onsubmit: (e) => {
    e.preventDefault();
    try {
      const data = new FormData(form);
      const text = (name) => String(data.get(name)).trim();
      const all = (name) => data.getAll(name).map((v) => String(v).trim());
      const shares = all("share").map(shareToBps);
      if (shares.some((s) => !s) || shares.reduce((a, b) => a + b, 0) !== 10000) throw new Error("สัดส่วนทุกระยะต้องมากกว่า 0 และรวมเป็น 100% พอดี");
      const titles = all("stepTitle"), details = all("deliverable");
      if (![text("title"), text("summary"), ...titles, ...details].every(Boolean)) throw new Error("กรอกชื่อและรายละเอียดให้ครบ");
      const project = [text("title"), text("summary"), Number(data.get("category")), parseAmount(text("goal")),
        ...["funding", "submit", "voting"].map((n) => Number(data.get(n)) * 60)];
      send(["createProject", [project, titles.map((t, i) => [t, details[i], shares[i]])]], (receipt, c) => {
        for (const log of receipt.logs) {
          const parsed = c.interface.parseLog(log);
          if (parsed?.name === "ProjectCreated") location.hash = "#/project/" + parsed.args.id;
        }
      });
    } catch (error) { notify(explain(error), true); }
  } },
    h("fieldset", { className: "panel" }, h("legend", {}, "ข้อมูลโครงการ"),
      h("label", {}, "ชื่อโครงการ", input("title", { maxLength: 50 })),
      h("label", {}, "รายละเอียด", h("textarea", { name: "summary", required: true, rows: 3, maxLength: 500 })),
      h("div", { className: "grid3" },
        h("label", {}, "หมวดหมู่", h("select", { name: "category" }, categories.map((n, i) => h("option", { value: String(i) }, n)))),
        h("label", {}, "เป้าหมายเงินทุน (ETH)", goal)),
      h("div", { className: "grid3" }, duration("ระยะเวลาระดมทุน (นาที)", "funding", "1440"),
        duration("เวลาส่งหลักฐาน (นาที)", "submit", "1440"), duration("เวลาโหวต (นาที)", "voting", "1440"))),
    h("h2", {}, "แผนระยะงานและสัดส่วนงบ"), steps, h("p", {}, add), summary,
    h("button", { className: "primary" }, "สร้างโครงการบน Sepolia"));
  addStep("30"); addStep("70"); update();
  return [h("h1", {}, "เปิดโครงการใหม่"), h("p", { className: "muted" }, "กำหนดแล้วแก้ไขไม่ได้ ทุกคนตรวจสอบแผนนี้ได้บนบล็อกเชน"), form];
}

/* ---------- หน้า: งานของฉัน ---------- */
async function portfolioPage() {
  const title = h("h1", {}, "งานของฉัน");
  if (!account) return [title, h("p", {}, "เชื่อมต่อ MetaMask เพื่อดูโครงการที่คุณสร้างหรือสนับสนุน")];
  const c = await contractReader();
  const items = (await Promise.all((await loadProjects(c)).map(async (x) => {
    const owner = same(account, x.p.creator);
    const [mine, refund] = await Promise.all([c.contributionOf(x.id, account), c.refundableOf(x.id, account)]);
    if (!owner && !mine) return null;
    let todo = "";
    if (refund) todo = `ขอเงินคืนได้ ${eth(refund)}`;
    else if (x.status === 2) {
      const rounds = await c.getSubmissions(x.id, x.p.current);
      const step = stage(x.p, x.status, rounds);
      if (owner && step.name === "evidence") todo = "ต้องส่งหลักฐาน";
      if (mine && step.name === "voting" && !await c.hasVoted(x.id, x.p.current, rounds.length, account)) todo = "รอคุณโหวต";
    }
    return { ...x, owner, mine, todo };
  }))).filter(Boolean);
  const section = (name, list, empty) => [h("h2", {}, `${name} (${list.length})`),
    list.length ? h("div", { className: "rows" }, list.map((x) => projectRow(x, x.todo || (x.owner ? "คุณเป็นเจ้าของ" : `คุณลง ${eth(x.mine)}`))))
      : h("p", { className: "muted" }, empty)];
  return [title,
    ...section("ต้องดำเนินการ", items.filter((x) => x.todo), "ไม่มีรายการค้าง"),
    ...section("โครงการที่ฉันสร้าง", items.filter((x) => x.owner), "ยังไม่ได้สร้างโครงการ"),
    ...section("โครงการที่ฉันสนับสนุน", items.filter((x) => x.mine), "ยังไม่ได้สนับสนุนโครงการ")];
}

/* ---------- หน้า: สมุดบัญชีกลาง ---------- */
async function ledgerPage() {
  const c = await contractReader();
  const projects = await loadProjects(c);
  const rows = (await Promise.all(projects.map(async ({ id }) => (await loadLedger(c, id)).map((e, order) => ({ e, id, order })))))
    .flat().sort((a, b) => Number(b.e.time - a.e.time) || b.id - a.id || b.order - a.order);
  const total = (kind) => rows.reduce((sum, r) => Number(r.e.kind) === kind ? sum + r.e.amount : sum, 0n);
  const download = () => {
    const lines = [["time_utc", "project", "type", "milestone", "wallet", "amount_eth", "project_balance_eth"],
      ...rows.map(({ e, id }) => [new Date(Number(e.time) * 1000).toISOString(), id, ["deposit", "release", "refund"][Number(e.kind)],
        Number(e.kind) === 1 ? Number(e.milestone) + 1 : "", e.account, ethers.formatEther(e.amount), ethers.formatEther(e.balanceAfter)])];
    const url = URL.createObjectURL(new Blob(["﻿" + lines.map((l) => l.join(",")).join("\n")], { type: "text/csv" }));
    h("a", { href: url, download: "milestonevault-ledger.csv" }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return [h("h1", {}, "สมุดบัญชีกลาง"), h("p", { className: "muted" }, "เงินเข้าและออกของทุกโครงการ อ่านตรงจาก Smart Contract"),
    h("div", { className: "stats" }, stat("เงินเข้า", eth(total(0))), stat("จ่ายตามระยะงาน", eth(total(1))), stat("คืนเงิน", eth(total(2))), stat("จำนวนรายการ", String(rows.length))),
    h("p", { style: "margin:18px 0 10px" }, h("button", { onclick: download, disabled: !rows.length }, "ดาวน์โหลด CSV")),
    ledgerTable(rows, true)];
}

/* ---------- เส้นทางหน้า ---------- */
async function render() {
  const mine = ++renderId;
  const [, route = "", param = ""] = location.hash.split("/");
  document.querySelectorAll("[data-nav]").forEach((a) => a.dataset.nav === route ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  try {
    if (!ethers) throw new Error("โหลดไลบรารี ethers ไม่สำเร็จ กรุณารีเฟรช");
    if (route === "new") return view.replaceChildren(...newPage());
    if (!config.address) throw new Error("ยังไม่ได้ตั้งค่า Contract: Deploy MilestoneVault บน Sepolia แล้วใส่ Address ใน config.js");
    if (view.dataset.hash !== location.hash) view.replaceChildren(h("p", {}, "กำลังอ่านข้อมูลจากบล็อกเชน…"));
    const page = route === "project" && /^[1-9]\d{0,9}$/.test(param) ? await projectPage(Number(param))
      : route === "portfolio" ? await portfolioPage()
      : route === "ledger" ? await ledgerPage() : await explorePage();
    if (mine !== renderId) return;
    view.dataset.hash = location.hash;
    view.replaceChildren(...page);
  } catch (error) {
    if (mine === renderId) view.replaceChildren(h("p", { className: "panel" }, explain(error)));
  }
}

$("members").append(...config.members.map((m) => h("li", {}, m)));
if (config.address) Object.assign($("explorer"), { href: `${config.explorer}/address/${config.address}`, hidden: false });
$("wallet").addEventListener("click", () => account ? setAccount(undefined) : connect().catch((e) => notify(explain(e), true)));
window.addEventListener("hashchange", () => { notify(""); view.dataset.hash = ""; void render().then(() => { view.focus({ preventScroll: true }); window.scrollTo(0, 0); }); });
window.ethereum?.on?.("accountsChanged", (list) => { if (account) setAccount(list[0]); });
window.ethereum?.on?.("chainChanged", () => { reading = undefined; if (location.hash !== "#/new") void render(); });
setInterval(() => {
  let expired = false;
  for (const node of document.querySelectorAll("[data-deadline]")) {
    const next = remaining(node.dataset.deadline);
    if (next === "หมดเวลา" && node.textContent !== next) expired = true;
    node.textContent = next;
  }
  // บล็อกใหม่อาจมาช้ากว่านาฬิกาของหน้าเว็บ จึงอ่านซ้ำหลายครั้ง และไม่รีเฟรชทับช่องที่กำลังกรอก
  if (expired) for (const delay of [3000, 20000, 45000]) setTimeout(() => {
    const typing = document.activeElement?.matches("#view input, #view textarea") && document.activeElement.value;
    if (!typing && location.hash !== "#/new") void render();
  }, delay);
}, 1000);
void render();
