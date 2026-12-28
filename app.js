/* 내 비서 — 앱 본체 (2026-09-15)
 *
 * 화면 4개: 캘린더 · 할 일 · 일기 · 설정. 자료는 Supabase(본인 줄만 보이는 잠금).
 * 알람: 서버(Supabase 1분 시계)가 웹 푸시로 보냅니다. 앱이 열려 있을 때는 이 파일이
 * 30초마다 "지금 울릴 것" 을 확인해 화면을 깜빡이고 소리·진동을 냅니다.
 * 자동 입찰 같은 것은 없습니다. 자료를 몰래 지우지 않습니다(지우기는 언제나 확인을 묻습니다).
 */
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const CFG = window.SEC_CONFIG;
const sb = createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);

const $ = (s, el = document) => el.querySelector(s);
const main = $("#main");
const tabs = $("#tabs");
import { FLASH_SECONDS, NAG_INTERVAL_MIN, NAG_REPEAT_MIN, VIBRATE, afterAction, fireAtOnSave, nagNotice, rangBefore, ringFromTimes } from "./supabase/functions/sec-send-alarms/plan.js";
import { timeField, wireTimeField } from "./timefield.js";

const REPEAT_NAMES = { none: "반복 없음", daily: "매일", weekdays: "평일(월~금)", weekly: "매주", monthly: "매월" };
const STATUS_NAMES = { todo: "예정", doing: "진행 중", done: "완료", closed: "마감" };
const DOW = ["일", "월", "화", "수", "목", "금", "토"];

let user = null;
let tab = history.state?.diary ? "diary" : "cal"; // 일기를 보다가 새로고침되면 일기로 돌아옵니다
let prevTab = "cal"; // 일기를 닫으면 돌아갈 화면
let diaryList = false; // 일기 화면에서 [지난 글] 목록을 보는 중인가
let calMonth = startOfMonth(new Date());
let selDay = ymd(new Date());
let items = [];
let diaries = {};
let diarySeq = 0; // 일기를 저장할 때마다 +1 (저장 전에 읽기 시작한 옛 자료로 되돌아가지 않게)
let drafts = {}; // 아직 [저장] 을 누르지 않은 일기 글 { 날짜: 글 }
let draftsOf = null; // drafts 가 누구 것인지 (user.id)
let diariesLoaded = false; // 일기를 한 번이라도 불러왔는가
let lastDay = null; // 마지막으로 앱을 본 날 (자정이 지났는지 알기 위해)
let editing = null; // 편집 중인 항목 (null = 없음, {} = 새 항목)
let trainForm = false; // 열차 예약대기 결제 알림 창을 띄웠는가
let ringing = new Set(); // 이미 화면에 띄운 알람 id
const rangKeys = new Set(); // 이미 소리 낸 "id|회차|차례"
let flashTimer = null;

// ── 도우미 ──────────────────────────────────────────────
function pad(n) { return String(n).padStart(2, "0"); }
function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function hm(d) { return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function startOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function whenText(iso) {
  if (!iso) return "날짜 없음";
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) ${hm(d)}`;
}
function isLate(it) { return it.due_at && new Date(it.due_at) < new Date() && (it.status === "todo" || it.status === "doing"); }
function toast(msg, tone = "good") {
  const el = document.createElement("div");
  el.className = `notice ${tone}`;
  el.style.cssText = "position:fixed;left:12px;right:12px;bottom:76px;z-index:50;box-shadow:0 4px 16px rgba(0,0,0,.15)";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ── 로그인 ──────────────────────────────────────────────
function renderAuth(msg = "") {
  tabs.hidden = true;
  document.body.classList.remove("memo");
  main.innerHTML = `
    <div class="auth card">
      <h2 style="margin:0 0 6px">로그인</h2>
      <p class="muted">처음이면 이메일과 비밀번호를 정해 [계정 만들기] 를 누르세요. 본인만 쓰는 공간입니다.</p>
      <label class="f"><span>이메일</span><input id="email" type="email" autocomplete="username" /></label>
      <label class="f" style="margin-top:8px"><span>비밀번호 (6자 이상)</span><input id="pw" type="password" autocomplete="current-password" /></label>
      ${msg ? `<div class="notice bad">${esc(msg)}</div>` : ""}
      <div class="row" style="margin-top:12px">
        <button class="btn" id="login">로그인</button>
        <button class="btn ghost" id="signup">계정 만들기</button>
      </div>
    </div>`;
  $("#login").onclick = async () => {
    const { error } = await sb.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#pw").value });
    if (error) renderAuth(/invalid/i.test(error.message) ? "이메일 또는 비밀번호가 맞지 않습니다." : "로그인하지 못했습니다: " + error.message);
  };
  $("#signup").onclick = async () => {
    const email = $("#email").value.trim(), password = $("#pw").value;
    if (!email || password.length < 6) return renderAuth("이메일과 6자 이상 비밀번호를 넣어 주세요.");
    const { error } = await sb.auth.signUp({ email, password });
    if (error) {
      // ★ 이미 만든 계정이면(한 번 더 눌렀을 때) 만들지 않고 바로 로그인해 봅니다 (2026-09-15 실제로 있었던 일)
      if (/already|exist|registered/i.test(error.message)) {
        const r0 = await sb.auth.signInWithPassword({ email, password });
        if (!r0.error) return;
        return renderAuth("이 이메일로 이미 계정이 있습니다. 처음 정한 비밀번호로 [로그인] 을 눌러 주세요. (비밀번호가 다르면 로그인이 안 됩니다)");
      }
      return renderAuth("계정을 만들지 못했습니다: " + error.message);
    }
    const r = await sb.auth.signInWithPassword({ email, password });
    if (r.error) renderAuth("계정은 만들었지만 로그인하지 못했습니다: " + r.error.message);
  };
}

// ── 자료 ────────────────────────────────────────────────
async function loadAll() {
  const seq = diarySeq;
  const [a, b] = await Promise.all([
    sb.from("sec_items").select("*").order("due_at", { ascending: true, nullsFirst: false }),
    sb.from("sec_diary").select("day,body,updated_at"),
  ]);
  if (a.error) toast("일정을 불러오지 못했습니다: " + a.error.message, "bad");
  if (b.error) toast("일기를 불러오지 못했습니다: " + b.error.message, "bad");
  items = a.data || [];
  if (!b.error && seq === diarySeq) {
    diaries = {};
    for (const d of b.data || []) diaries[d.day] = d;
    diariesLoaded = true;
  }
}

async function saveItem(data) {
  // ★ 이미 울린(지난) 일정을 무엇이든 고쳐 저장하면 다시 알림을 끕니다. 반복 알람은 다음 회차로 넘깁니다 (plan.js fireAtOnSave)
  const fireAt = fireAtOnSave(data, new Date(), !data.id);
  const payload = {
    title: data.title.trim(),
    memo: data.memo ?? "",
    due_at: fireAt || data.due_at,
    repeat: data.repeat,
    repeat_days: data.repeat_days || [],
    notify: !!data.notify,
    status: data.status,
    next_fire_at: fireAt,
  };
  const q = data.id ? sb.from("sec_items").update(payload).eq("id", data.id) : sb.from("sec_items").insert(payload);
  const { error } = await q;
  if (error) throw new Error(error.message);
}

async function updateItem(id, patch) {
  const it = items.find((x) => x.id === id);
  const merged = { ...it, ...patch };
  await saveItem(merged);
}

async function deleteItem(id) {
  const { error } = await sb.from("sec_items").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

// ── 화면 뼈대 ────────────────────────────────────────────
function setTab(t) {
  tab = t; trainForm = false;
  for (const b of tabs.querySelectorAll("button")) b.classList.toggle("on", b.dataset.tab === t);
  render();
}
tabs.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  if (b.dataset.tab === "diary") openDiary(ymd(new Date())); else setTab(b.dataset.tab);
});

function render() {
  if (!user) return;
  tabs.hidden = false;
  document.body.classList.toggle("memo", tab === "diary" && !editing && !trainForm);
  $("#top-right").innerHTML = `<button class="btn ghost small" id="train">🚆 열차</button> <button class="btn ghost small" id="add">+ 추가</button>`;
  $("#add").onclick = () => { trainForm = false; openEditor({}); };
  $("#train").onclick = () => { editing = null; trainForm = true; render(); };
  if (editing) return renderEditor();
  if (trainForm) return renderTrain();
  if (tab === "cal") renderCal();
  else if (tab === "todo") renderTodo();
  else if (tab === "diary") renderDiary();
  else renderSettings();
}

// 앱이 스스로 새로 고칠 때(30초마다 · 다시 볼 때)는 이것을 씁니다.
// ★ 2026-12-27 대표님 요청: 일기를 쓰는 중에 화면을 다시 그리면 글쓰기가 끊겨서, 커서가 일기 칸에 있으면 그대로 둡니다
function writingDiary() { return ["d-body", "diary-quick"].includes(document.activeElement?.id); }
function refresh() { if (writingDiary()) return; rollDay(); render(); }

// ── 캘린더 ──────────────────────────────────────────────
function renderCal() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const first = new Date(y, m, 1);
  const startDow = first.getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const cells = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= days; d++) cells.push(new Date(y, m, d));
  const byDay = {};
  for (const it of items) if (it.due_at) { const k = ymd(new Date(it.due_at)); (byDay[k] ||= []).push(it); }
  const today = ymd(new Date());

  main.innerHTML = `
    <div class="card">
      <div class="cal-head">
        <button class="btn ghost small" id="prev">‹ 지난달</button>
        <h2>${y}년 ${m + 1}월</h2>
        <button class="btn ghost small" id="next">다음달 ›</button>
      </div>
      <div class="cal">
        ${DOW.map((d, i) => `<div class="dow ${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${d}</div>`).join("")}
        ${cells.map((d) => {
          if (!d) return `<div></div>`;
          const k = ymd(d);
          const list = byDay[k] || [];
          const dots = list.slice(0, 4).map((it) => `<span class="dot ${it.status === "done" || it.status === "closed" ? "done" : ""}"></span>`).join("") + (savedText(k) ? `<span class="dot diary"></span>` : "");
          return `<button class="day ${k === today ? "today" : ""} ${k === selDay ? "sel" : ""}" data-day="${k}">
            <span class="n ${d.getDay() === 0 ? "sun" : d.getDay() === 6 ? "sat" : ""}">${d.getDate()}</span><span class="dots">${dots}</span></button>`;
        }).join("")}
      </div>
      <p class="muted" style="margin:8px 0 0">주황 점 = 일정 · 초록 점 = 완료 · 파랑 점 = 일기</p>
    </div>
    <div class="card">
      <div class="row between">
        <h3 style="margin:0">${selDay.slice(5).replace("-", "/")} 일정</h3>
        <button class="btn small" id="add-day">+ 이날 일정</button>
      </div>
      <div id="day-list" style="margin-top:8px"></div>
      <div class="row between" style="margin:14px 0 6px"><h3 style="margin:0">이날 일기</h3><button class="btn ghost small" id="diary-full">크게 쓰기</button></div>
      <textarea id="diary-quick" placeholder="오늘 있었던 일, 생각을 적고 [일기 저장] 을 누르세요.">${esc(diaryText(selDay))}</textarea>
      <button class="btn big" id="diary-save" style="margin-top:8px">일기 저장</button>
      <p class="muted" id="diary-state"></p>
    </div>`;
  $("#prev").onclick = () => { calMonth = new Date(y, m - 1, 1); render(); };
  $("#next").onclick = () => { calMonth = new Date(y, m + 1, 1); render(); };
  for (const b of main.querySelectorAll(".day")) b.onclick = () => { selDay = b.dataset.day; render(); };
  $("#diary-full").onclick = () => openDiary(selDay);
  $("#add-day").onclick = () => openEditor({ due_at: new Date(selDay + "T09:00:00").toISOString() });
  renderItemList($("#day-list"), (byDay[selDay] || []), "이날 일정이 없습니다.");
  wireDiary($("#diary-quick"), $("#diary-save"), $("#diary-state"), selDay);
}

// ── 일정 목록 (공통) ─────────────────────────────────────
function renderItemList(el, list, emptyText) {
  if (!list.length) { el.innerHTML = `<p class="muted">${emptyText}</p>`; return; }
  el.innerHTML = list.map((it) => `
    <div class="item ${it.status === "done" || it.status === "closed" ? "done" : ""}" data-id="${it.id}">
      <div class="row between">
        <span class="t">${esc(it.title)}</span>
        <span class="pill ${it.status}">${STATUS_NAMES[it.status]}</span>
      </div>
      ${it.memo ? `<div class="m">${esc(it.memo)}</div>` : ""}
      <div class="when ${isLate(it) ? "late" : ""}">${it.due_at ? "⏰ " + whenText(it.due_at) : "날짜 없음"}${it.repeat !== "none" ? " · " + REPEAT_NAMES[it.repeat] : ""}${it.notify === false ? " · 알림 꺼짐" : ""}</div>
      <div class="row" style="margin-top:6px">
        ${isTrain(it) ? `<a class="btn small" href="${korailLink()}">코레일톡 열기</a>` : ""}
        ${it.status !== "done" ? `<button class="btn ghost small" data-act="done">완료</button>` : `<button class="btn ghost small" data-act="todo">다시 예정</button>`}
        ${it.status !== "doing" && it.status !== "done" ? `<button class="btn ghost small" data-act="doing">진행 중</button>` : ""}
        ${it.status !== "closed" ? `<button class="btn ghost small" data-act="closed">마감</button>` : ""}
        <button class="btn ghost small" data-act="snooze">날짜 바꾸기</button>
        <button class="btn ghost small" data-act="edit">고치기</button>
        <button class="btn danger small" data-act="del">지우기</button>
      </div>
    </div>`).join("");
  el.onclick = async (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const id = b.closest(".item").dataset.id;
    const it = items.find((x) => x.id === id);
    try {
      if (b.dataset.act === "edit") return openEditor(it);
      if (b.dataset.act === "del") {
        if (!confirm(`'${it.title}' 을(를) 지울까요? 되돌릴 수 없습니다.`)) return;
        await deleteItem(id);
      } else if (b.dataset.act === "snooze") {
        return openSnooze(it);
      } else {
        await updateItem(id, { status: b.dataset.act });
      }
      await loadAll(); render(); toast("저장했습니다.");
    } catch (err) { toast("저장하지 못했습니다: " + err.message, "bad"); }
  };
}

// ── 날짜 바꾸기 (진행 → 미루기) ───────────────────────────
function openSnooze(it, afterAlarm = false) {
  const box = $("#alarm-modal");
  box.classList.remove("hidden");
  const base = it.due_at ? new Date(it.due_at) : new Date();
  box.innerHTML = `<div class="box" style="border-color:var(--accent)">
    <h2>${esc(it.title)}</h2>
    <p class="muted">언제로 바꿀까요? (지금 ${whenText(it.due_at)})</p>
    <div class="btns">
      <button class="btn ghost" data-min="60">1시간 뒤</button>
      <button class="btn ghost" data-min="180">3시간 뒤</button>
      <button class="btn ghost" data-day="1">내일 같은 시각</button>
      <button class="btn ghost" data-day="7">일주일 뒤</button>
    </div>
    <div class="grid2" style="margin-top:10px">
      <label class="f"><span>날짜</span><input type="date" id="sn-date" value="${ymd(base)}"></label>
      <div class="f"><span>시간</span>${timeField("sn-time", hm(base))}</div>
    </div>
    <div class="row" style="margin-top:10px">
      <button class="btn" id="sn-ok">이 날짜로 (진행 중)</button>
      <button class="btn ghost" id="sn-cancel">닫기</button>
    </div>
  </div>`;
  wireTimeField("sn-time");
  const apply = async (d) => {
    try {
      await updateItem(it.id, { due_at: d.toISOString(), status: "doing" });
      box.classList.add("hidden"); stopFlash();
      await loadAll(); render(); toast("날짜를 바꿨습니다: " + whenText(d.toISOString()));
    } catch (err) { toast("바꾸지 못했습니다: " + err.message, "bad"); }
  };
  box.querySelectorAll("[data-min]").forEach((b) => b.onclick = () => apply(new Date(Date.now() + Number(b.dataset.min) * 60000)));
  box.querySelectorAll("[data-day]").forEach((b) => b.onclick = () => { const d = new Date(base); d.setDate(d.getDate() + Number(b.dataset.day)); if (d < new Date()) d.setTime(Date.now() + 86400000); apply(d); });
  $("#sn-ok").onclick = () => {
    if (!$("#sn-date").value || !$("#sn-time").value) return toast("날짜와 시간을 확인해 주세요. (시 0~23, 분 0~59)", "bad");
    apply(new Date(`${$("#sn-date").value}T${$("#sn-time").value}:00`));
  };
  $("#sn-cancel").onclick = () => { box.classList.add("hidden"); stopFlash(); };
}

// ── 편집 ────────────────────────────────────────────────
function openEditor(it) { editing = { ...it }; render(); }
function renderEditor() {
  const it = editing;
  const d = it.due_at ? new Date(it.due_at) : null;
  const days = it.repeat_days || [];
  main.innerHTML = `
    <div class="card">
      <h2 style="margin:0 0 10px">${it.id ? "일정 고치기" : "새 일정 · 알람"}</h2>
      <label class="f"><span>제목 *</span><input type="text" id="e-title" value="${esc(it.title || "")}" placeholder="예: 거래처 전화" /></label>
      <label class="f" style="margin-top:8px"><span>메시지 (알람에 함께 나옵니다)</span><textarea id="e-memo" placeholder="예: 김 사장님께 계약서 확인 요청">${esc(it.memo || "")}</textarea></label>
      <div class="grid2" style="margin-top:8px">
        <label class="f"><span>날짜</span><input type="date" id="e-date" value="${d ? ymd(d) : selDay}" /></label>
        <div class="f"><span>시간</span>${timeField("e-time", d ? hm(d) : "09:00")}</div>
      </div>
      <label class="f" style="margin-top:8px"><span>반복</span>
        <select id="e-repeat">${Object.entries(REPEAT_NAMES).map(([k, v]) => `<option value="${k}" ${(it.repeat || "none") === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      </label>
      <div id="e-days" class="chips" style="margin-top:8px; ${(it.repeat || "none") === "weekly" ? "" : "display:none"}">
        ${DOW.map((n, i) => `<button type="button" class="chip ${days.includes(i) ? "on" : ""}" data-d="${i}">${n}</button>`).join("")}
      </div>
      <div class="grid2" style="margin-top:8px">
        <label class="f"><span>상태</span>
          <select id="e-status">${Object.entries(STATUS_NAMES).map(([k, v]) => `<option value="${k}" ${(it.status || "todo") === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        </label>
        <label class="f"><span>알림</span>
          <select id="e-notify"><option value="1" ${it.notify !== false ? "selected" : ""}>그 시간에 알림</option><option value="0" ${it.notify === false ? "selected" : ""}>알림 없음</option></select>
        </label>
      </div>
      <div id="e-err"></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="e-save">저장</button>
        <button class="btn ghost" id="e-cancel">취소</button>
        ${it.id ? `<button class="btn danger" id="e-del">지우기</button>` : ""}
      </div>
    </div>`;
  wireTimeField("e-time");
  $("#e-repeat").onchange = (e) => { $("#e-days").style.display = e.target.value === "weekly" ? "" : "none"; };
  $("#e-days").onclick = (e) => { const b = e.target.closest(".chip"); if (b) b.classList.toggle("on"); };
  $("#e-cancel").onclick = () => { editing = null; render(); };
  if (it.id) $("#e-del").onclick = async () => {
    if (!confirm(`'${it.title}' 을(를) 지울까요? 되돌릴 수 없습니다.`)) return;
    try { await deleteItem(it.id); editing = null; await loadAll(); render(); toast("지웠습니다."); } catch (err) { $("#e-err").innerHTML = `<div class="notice bad">${esc(err.message)}</div>`; }
  };
  $("#e-save").onclick = async () => {
    const title = $("#e-title").value.trim();
    if (!title) return ($("#e-err").innerHTML = `<div class="notice bad">제목을 넣어 주세요.</div>`);
    const date = $("#e-date").value, time = $("#e-time").value;
    if (date && !time) return ($("#e-err").innerHTML = `<div class="notice bad">시간을 확인해 주세요. (시 0~23, 분 0~59)</div>`);
    const due = date ? new Date(`${date}T${time}:00`).toISOString() : null;
    const repeat = $("#e-repeat").value;
    const notify = $("#e-notify").value === "1"; // 저장 뒤에는 이 칸이 사라지므로 먼저 읽어 둡니다
    const repeat_days = [...$("#e-days").querySelectorAll(".chip.on")].map((b) => Number(b.dataset.d));
    try {
      await saveItem({ id: it.id, title, memo: $("#e-memo").value, due_at: due, repeat, repeat_days, status: $("#e-status").value, notify });
      editing = null; if (date) selDay = date;
      await loadAll(); render(); toast(due && notify ? "저장했습니다. " + whenText(due) + " 에 알림이 갑니다." : "저장했습니다.");
    } catch (err) { $("#e-err").innerHTML = `<div class="notice bad">저장하지 못했습니다: ${esc(err.message)}</div>`; }
  };
}

// ── 열차 예약대기 결제 알림 (2026-11-01 대표님 요청) ─────────
// 자리 잡기는 코레일톡 공식 '예약대기' 가 합니다 (코레일은 자동 예매 프로그램을 막음 — 직접 확인함).
// 내비서는 결제를 잊지 않게 알려 드리고, 알림에서 코레일톡을 바로 엽니다.
const TRAIN_MARK = "🚆";
const STATIONS = ["서울", "용산", "영등포", "광명", "수원", "천안아산", "오송", "대전", "김천(구미)", "동대구", "신경주", "울산(통도사)", "포항", "부산", "구포", "밀양", "마산", "창원중앙", "진주", "익산", "전주", "광주송정", "목포", "순천", "여수EXPO", "청량리", "강릉", "안동"];
const TRAIN_WHEN = { h3: "출발 3시간 전", h1: "출발 1시간 전", eve: "전날 저녁 9시", self: "직접 고르기" };
function isTrain(it) { return String(it.title || "").startsWith(TRAIN_MARK); }
// 안드로이드는 코레일톡 앱을 바로 열고(없으면 코레일 홈페이지), 그 밖에서는 코레일 홈페이지를 엽니다.
function korailLink() {
  const web = "https://www.korail.com/ticket/search/general";
  if (/Android/i.test(navigator.userAgent)) return `intent://#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.korail.talk;S.browser_fallback_url=${encodeURIComponent(web)};end`;
  return web;
}
function trainAlarmAt(dep, kind, selfVal) {
  if (kind === "h3") return new Date(dep.getTime() - 3 * 3600000);
  if (kind === "h1") return new Date(dep.getTime() - 3600000);
  if (kind === "eve") { const d = new Date(dep); d.setDate(d.getDate() - 1); d.setHours(21, 0, 0, 0); return d; }
  return selfVal ? new Date(selfVal) : null;
}
function renderTrain() {
  let last = {};
  try { last = JSON.parse(localStorage.getItem("sec.train.last") || "{}"); } catch { /* 저장 못 하는 환경 */ }
  main.innerHTML = `
    <div class="card">
      <h2 style="margin:0 0 6px">${TRAIN_MARK} 열차 예약대기 결제 알림</h2>
      <div class="notice">
        <b>1.</b> 코레일톡에서 원하는 열차에 <b>예약대기</b>를 먼저 신청하세요. 빈자리가 나면 코레일이 자리를 잡아 줍니다.<br>
        <b>2.</b> 자리가 잡히면 정해진 시간 안에 <b>결제만</b> 하시면 됩니다. 내비서가 결제를 잊지 않게 알려 드립니다.
      </div>
      <div class="row" style="margin-top:8px"><a class="btn ghost small" href="${korailLink()}">코레일톡 열어 예약대기 신청</a></div>
      <datalist id="t-stations">${STATIONS.map((s) => `<option value="${s}">`).join("")}</datalist>
      <div class="grid2" style="margin-top:12px">
        <label class="f"><span>출발역</span><input type="text" id="t-from" list="t-stations" value="${esc(last.from || "서울")}" /></label>
        <label class="f"><span>도착역</span><input type="text" id="t-to" list="t-stations" value="${esc(last.to || "부산")}" /></label>
      </div>
      <div class="grid2" style="margin-top:8px">
        <label class="f"><span>열차 날짜</span><input type="date" id="t-date" value="${selDay}" /></label>
        <div class="f"><span>출발 시각</span>${timeField("t-time", "09:00")}</div>
      </div>
      <label class="f" style="margin-top:8px"><span>언제 알려 드릴까요?</span>
        <select id="t-when">${Object.entries(TRAIN_WHEN).map(([k, v]) => `<option value="${k}" ${k === (last.when || "h3") ? "selected" : ""}>${v}</option>`).join("")}</select>
      </label>
      <div class="grid2" id="t-self-wrap" style="margin-top:8px;display:none">
        <label class="f"><span>알림 날짜</span><input type="date" id="t-self-date" value="${selDay}" /></label>
        <div class="f"><span>알림 시각</span>${timeField("t-self-time", "09:00")}</div>
      </div>
      <label class="f" style="margin-top:8px"><span>메모 (선택)</span><input type="text" id="t-memo" placeholder="예: KTX 101, 특실" /></label>
      <p class="muted" id="t-preview" style="margin:8px 0 0"></p>
      <div id="t-err"></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="t-save">알림 저장</button>
        <button class="btn ghost" id="t-cancel">취소</button>
      </div>
    </div>`;
  const dep = () => new Date(`${$("#t-date").value}T${$("#t-time").value}:00`);
  const self = () => ($("#t-self-date").value && $("#t-self-time").value ? `${$("#t-self-date").value}T${$("#t-self-time").value}` : "");
  const at = () => trainAlarmAt(dep(), $("#t-when").value, self());
  const preview = () => {
    $("#t-self-wrap").style.display = $("#t-when").value === "self" ? "" : "none";
    const a = at();
    $("#t-preview").textContent = a && !isNaN(a) ? `알림: ${whenText(a.toISOString())}` : "";
  };
  for (const id of ["#t-date", "#t-when", "#t-self-date"]) $(id).oninput = preview;
  wireTimeField("t-time", preview); wireTimeField("t-self-time", preview);
  preview();
  $("#t-cancel").onclick = () => { trainForm = false; render(); };
  $("#t-save").onclick = async () => {
    const from = $("#t-from").value.trim(), to = $("#t-to").value.trim();
    const d = dep(), a = at();
    const err = (m) => ($("#t-err").innerHTML = `<div class="notice bad">${esc(m)}</div>`);
    if (!from || !to) return err("출발역과 도착역을 넣어 주세요.");
    if (!$("#t-date").value || isNaN(d)) return err("열차 날짜와 출발 시각을 넣어 주세요.");
    if (!a || isNaN(a)) return err("알림 날짜·시각을 골라 주세요.");
    if (a <= new Date()) return err("알림 시각이 이미 지났습니다. '직접 고르기' 로 지금 이후 시각을 골라 주세요.");
    const memo = [`${whenText(d.toISOString())} 출발 열차 (코레일톡 예약대기)`, "자리가 잡혔으면 결제하세요. 아직이면 코레일톡에서 대기 상태를 확인하세요.", $("#t-memo").value.trim()].filter(Boolean).join("\n");
    try {
      await saveItem({ title: `${TRAIN_MARK} 열차 결제 확인 · ${from}→${to}`, memo, due_at: a.toISOString(), repeat: "none", repeat_days: [], status: "todo", notify: true });
      try { localStorage.setItem("sec.train.last", JSON.stringify({ from, to, when: $("#t-when").value })); } catch { /* 저장 못 하는 환경 */ }
      trainForm = false; selDay = ymd(a);
      await loadAll(); render(); toast(`저장했습니다. ${whenText(a.toISOString())} 에 알려 드립니다.`);
    } catch (e) { err("저장하지 못했습니다: " + e.message); }
  };
}

// ── 할 일 ──────────────────────────────────────────────
function renderTodo() {
  const open = items.filter((i) => i.status === "todo" || i.status === "doing").sort((a, b) => (a.due_at || "9") > (b.due_at || "9") ? 1 : -1);
  const late = open.filter(isLate);
  const closed = items.filter((i) => i.status === "done" || i.status === "closed").sort((a, b) => (a.due_at || "") < (b.due_at || "") ? 1 : -1).slice(0, 30);
  main.innerHTML = `
    ${late.length ? `<div class="notice bad">지난 일정 ${late.length}건이 있습니다. 완료·마감하거나 날짜를 바꿔 주세요.</div>` : ""}
    <div class="card"><h3 style="margin:0 0 8px">해야 할 일 ${open.length}건</h3><div id="open"></div></div>
    <div class="card"><h3 style="margin:0 0 8px">끝난 일 (최근 30건)</h3><div id="closed"></div></div>`;
  renderItemList($("#open"), open, "해야 할 일이 없습니다. 위 [+ 추가] 로 넣어 두세요.");
  renderItemList($("#closed"), closed, "아직 없습니다.");
}

// ── 일기 ──────────────────────────────────────────────
// ★ 2026-12-28 대표님 요청: 일기를 누르면 화면 가득 메모장만 — 위 제목·아래 단추줄을 숨기고(body.memo) 글칸이 화면을 다 씁니다.
//   휴대폰 '뒤로' 로도 나올 수 있게 방문 기록에 한 칸씩 넣습니다 (1 = 메모장, 2 = 지난 글 목록).
function openDiary(day) {
  if (tab !== "diary") prevTab = tab;
  selDay = day; diaryList = false;
  history.pushState({ diary: 1 }, "");
  setTab("diary");
}
function diaryUp() {
  if (diaryList) { diaryList = false; return render(); }
  if (Object.keys(drafts).length) toast("아직 저장하지 않은 글이 있습니다. 이 기기에는 그대로 남아 있습니다.", "warn");
  setTab(prevTab);
}
function diaryBack() { if (history.state?.diary) history.back(); else diaryUp(); }
window.addEventListener("popstate", () => {
  if (!user || tab !== "diary" || /alarm=/.test(location.hash)) return;
  const depth = history.state?.diary || 0;
  if (depth === 0) { diaryList = false; diaryUp(); } else if (depth === 1 && diaryList) diaryUp();
});
function renderDiary() {
  if (diaryList) return renderDiaryList();
  const old = $("#d-body"); // 스스로 새로 고칠 때 읽던 자리를 지킵니다
  const keep = old?.dataset.day === selDay ? old.scrollTop : 0;
  main.innerHTML = `
    <div class="memo-bar">
      <button class="btn ghost small" id="d-close">‹ 닫기</button>
      <input type="date" id="d-day" value="${selDay}" aria-label="날짜">
      <button class="btn ghost small" id="d-list">지난 글</button>
      <button class="btn small" id="d-save" data-label="저장">저장</button>
    </div>
    <p class="muted" id="d-state"></p>
    <textarea id="d-body" data-day="${selDay}" placeholder="여기에 적고 [저장] 을 누르세요.">${esc(diaryText(selDay))}</textarea>`;
  $("#d-close").onclick = diaryBack;
  $("#d-list").onclick = () => { diaryList = true; history.pushState({ diary: 2 }, ""); render(); };
  $("#d-day").onchange = (e) => { selDay = e.target.value || ymd(new Date()); render(); };
  const ta = $("#d-body");
  wireDiary(ta, $("#d-save"), $("#d-state"), selDay);
  ta.scrollTop = keep;
  ta.onpointerup = (e) => { tapY = e.clientY - ta.getBoundingClientRect().top; };
}
function renderDiaryList() {
  const days = [...new Set([...Object.keys(diaries).filter((k) => diaries[k].body), ...Object.keys(drafts)])].sort().reverse();
  main.innerHTML = `
    <div class="memo-bar"><button class="btn ghost small" id="d-close">‹ 메모로</button><h3 style="margin:0">지난 글</h3></div>
    <div class="memo-list">
      ${days.length ? days.slice(0, 60).map((k) => `<div class="item" data-day="${k}"><div class="t">${k}${k in drafts ? ` <span class="pill todo">저장 안 함</span>` : ""}</div><div class="m">${esc(diaryText(k).slice(0, 120))}${diaryText(k).length > 120 ? "…" : ""}</div></div>`).join("") : `<p class="muted">아직 쓴 글이 없습니다.</p>`}
    </div>`;
  $("#d-close").onclick = diaryBack;
  main.querySelectorAll(".item[data-day]").forEach((el) => el.onclick = () => { selDay = el.dataset.day; diaryBack(); });
}
// 휴대폰 자판이 올라오면 남은 높이에 맞춰 메모장을 줄입니다. 누른 자리가 자판에 가려질 때는 그만큼 글을 올립니다.
let tapY = 0;
function fitMemo() {
  const v = window.visualViewport;
  if (!v || v.scale > 1.01) return; // 손가락으로 확대한 때는 그대로
  document.documentElement.style.setProperty("--memo-top", v.offsetTop + "px");
  document.documentElement.style.setProperty("--memo-h", v.height + "px");
  const ta = $("#d-body");
  if (!ta || document.activeElement !== ta) return;
  const over = tapY - (ta.clientHeight - 40);
  if (over > 0) { ta.scrollTop += over; tapY -= over; }
}
window.visualViewport?.addEventListener("resize", fitMemo);
window.visualViewport?.addEventListener("scroll", fitMemo);
fitMemo();
// ★ 2026-12-27 대표님 요청: 자동 저장을 없애고 [일기 저장] 을 누를 때만 저장합니다.
//   아직 저장하지 않은 글은 이 기기에만 적어 두어(drafts) 날짜를 옮기거나 앱이 꺼져도 남습니다. 저장하면 지웁니다.
function draftKey() { return "sec.diary.draft." + draftsOf; }
function loadDrafts() {
  if (draftsOf === user.id) return;
  draftsOf = user.id;
  try { drafts = JSON.parse(localStorage.getItem(draftKey()) || "{}"); lastDay = localStorage.getItem("sec.diary.day." + draftsOf); } catch { drafts = {}; lastDay = null; }
}
function storeDrafts() {
  try {
    if (Object.keys(drafts).length) localStorage.setItem(draftKey(), JSON.stringify(drafts)); else localStorage.removeItem(draftKey());
  } catch { /* 저장 못 하는 환경 */ }
}
function setDraft(day, body) {
  if (body === savedText(day)) delete drafts[day]; else drafts[day] = body;
  storeDrafts();
}
// ★ 2026-12-27 대표님 요청: 일기를 메모장으로 — 자정이 지나면 글이 다음 날로 이어집니다.
//   오늘 저장한 글이 없으면 가장 가까운 지난날의 글을 오늘 글로 보여 줍니다. 지난날 글은 그대로 남고, 고쳐서 저장하면 오늘 글이 됩니다.
//   (지우고 저장하면 빈 글이 저장되므로 다음 날도 빈 메모로 시작합니다)
function carriedFrom(day) {
  if (diaries[day] || day !== ymd(new Date())) return null;
  return Object.keys(diaries).filter((k) => k < day).sort().pop() || null;
}
function savedText(day) { return diaries[carriedFrom(day) || day]?.body || ""; }
function diaryText(day) { return drafts[day] ?? savedText(day); }
// 날짜가 바뀌었으면 보던 화면을 새 오늘로 옮기고, 저장하지 않은 어제 글도 오늘로 옮깁니다 (오늘 글이 이미 있으면 어제 것으로 둡니다)
function rollDay() {
  const today = ymd(new Date());
  if (!diariesLoaded || lastDay === today) return;
  if (lastDay && lastDay < today) {
    if (lastDay in drafts && !(today in drafts) && !diaries[today]) { drafts[today] = drafts[lastDay]; delete drafts[lastDay]; storeDrafts(); }
    if (selDay === lastDay) { selDay = today; calMonth = startOfMonth(new Date()); }
  }
  lastDay = today;
  try { localStorage.setItem("sec.diary.day." + draftsOf, today); } catch { /* 저장 못 하는 환경 */ }
}
function wireDiary(ta, btn, state, day) {
  let saving = false;
  const label = btn.dataset.label || "일기 저장";
  const show = () => {
    const unsaved = day in drafts, from = carriedFrom(day);
    // 아직 한 번도 못 불러왔으면 막아 둡니다 — 이어질 메모가 안 보이는 채로 새로 써서 덮지 않게
    ta.disabled = !diariesLoaded && !unsaved;
    btn.disabled = saving || !unsaved;
    btn.textContent = saving ? "저장 중..." : label;
    state.className = "muted";
    state.textContent = unsaved ? `아직 저장하지 않았습니다. [${label}] 을 눌러 주세요.` : ta.disabled ? "일기를 아직 불러오지 못했습니다. 인터넷을 확인해 주세요. 곧 다시 불러옵니다." : diaries[day]?.updated_at ? "저장됨 " + whenText(diaries[day].updated_at) : from && savedText(day) ? `${Number(from.slice(5, 7))}/${Number(from.slice(8))} 글을 이어 왔습니다.` : "";
  };
  ta.oninput = () => { setDraft(day, ta.value); show(); };
  btn.onclick = async () => {
    const body = ta.value;
    saving = true; show();
    const { error } = await sb.from("sec_diary").upsert({ day, body, user_id: user.id }, { onConflict: "user_id,day" });
    saving = false;
    if (error) { show(); state.textContent = "저장하지 못했습니다: " + error.message; state.className = "notice bad"; return; }
    diarySeq++;
    diaries[day] = { day, body, updated_at: new Date().toISOString() };
    setDraft(day, diaryText(day)); // 저장하는 동안 더 쓴 글이 있으면 그것은 '저장 안 함' 으로 남습니다
    show(); toast("일기를 저장했습니다.");
    if (!editing && !trainForm) refresh();
  };
  show();
}

// ── 설정 · 알림 받기 ──────────────────────────────────────
async function pushState() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return { ok: false, why: "이 브라우저는 푸시 알림을 지원하지 않습니다. 안드로이드 크롬으로 열어 주세요." };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  return { ok: true, sub, perm: Notification.permission };
}
function b64ToU8(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function subscribePush() {
  const reg = await navigator.serviceWorker.ready;
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("알림 권한을 허용해 주셔야 합니다.");
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(CFG.vapidPublicKey) });
  const j = sub.toJSON();
  const label = /Android/i.test(navigator.userAgent) ? "안드로이드" : /iPhone|iPad/i.test(navigator.userAgent) ? "아이폰" : "PC";
  const { error } = await sb.from("sec_push_subscriptions").upsert(
    { user_id: user.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, label: label + " " + (navigator.userAgent.match(/Chrome\/\d+|Safari\/\d+/) || [""])[0] },
    { onConflict: "user_id,endpoint" },
  );
  if (error) throw new Error(error.message);
}
// 서비스워커가 적어 둔 수신 기록 읽기 (진단)
function readReceipts() {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open("sec-diag", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("receipts", { autoIncrement: true });
      open.onerror = () => resolve([]);
      open.onsuccess = () => {
        const db = open.result;
        const req = db.transaction("receipts").objectStore("receipts").getAll();
        req.onsuccess = () => { db.close(); resolve((req.result || []).slice(-30).reverse()); };
        req.onerror = () => resolve([]);
      };
    } catch { resolve([]); }
  });
}

async function renderSettings() {
  const st = await pushState();
  const receipts = await readReceipts();
  const { data: devices } = await sb.from("sec_push_subscriptions").select("id,label,created_at,last_ok_at,fail_count").order("created_at");
  const { data: logs } = await sb.from("sec_alarm_log").select("fired_at,devices,sent,detail").order("fired_at", { ascending: false }).limit(10);
  const mine = st.sub ? (devices || []).find((d) => d.endpoint === st.sub.endpoint) : null;
  main.innerHTML = `
    <div class="card">
      <h3 style="margin:0 0 6px">이 기기에서 알림 받기</h3>
      ${!st.ok ? `<div class="notice warn">${esc(st.why)}</div>` : `
        <p class="muted">${st.sub ? "이 기기는 등록돼 있습니다. 앱을 닫아도 알람이 옵니다." : "아직 등록되지 않았습니다. 아래 단추를 누르고 알림을 허용해 주세요."}</p>
        <div class="row">
          <button class="btn" id="p-on">${st.sub ? "다시 등록" : "이 기기에서 알림 받기"}</button>
          <button class="btn ghost" id="p-test" ${st.sub ? "" : "disabled"}>시험 알림 (1분 안에)</button>
        </div>
        <p class="muted" style="margin-top:6px">휴대폰: 기본 알림음 + 진동이 연속으로 ${RING_TIMES}번. PC: 크롬 알림 + 앱이 열려 있으면 화면 깜빡임과 소리 ${RING_TIMES}번. 알림을 누르거나 지우면 그 자리에서 멈춥니다. 시간·날짜·완료 등을 바꾸지 않으면 ${NAG_INTERVAL_MIN}분 뒤 다시, 그 뒤로는 고칠 때까지 ${NAG_REPEAT_MIN / 60}시간마다 알립니다.</p>`}
    </div>
    <div class="card"><h3 style="margin:0 0 6px">등록된 기기 ${(devices || []).length}대</h3>
      ${(devices || []).map((d) => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--line)"><span>${esc(d.label || "기기")} <span class="muted">${d.last_ok_at ? "마지막 성공 " + whenText(d.last_ok_at) : ""}${d.fail_count ? " · 실패 " + d.fail_count : ""}</span></span><button class="btn danger small" data-dev="${d.id}">빼기</button></div>`).join("") || `<p class="muted">없음</p>`}
    </div>
    <div class="card"><h3 style="margin:0 0 6px">이 기기가 받은 알림 기록 <span class="muted" style="font-weight:normal">(진단용)</span></h3>
      <p class="muted">서버가 보낸 시각(아래 "최근 울린 기록")과 견줘 보세요. 화면이 꺼진 동안 받았으면 시각이 같고, 화면을 켤 때야 받았으면 늦습니다.</p>
      ${receipts.map((r) => `<div class="muted">${new Date(r.at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} · ${esc(String(r.title || ""))}${r.ring > 1 ? " (다시 알림)" : ""}</div>`).join("") || `<p class="muted">아직 이 기기가 받은 알림이 없습니다 (새 판을 받은 뒤부터 기록됩니다)</p>`}
    </div>
    <div class="card"><h3 style="margin:0 0 6px">최근 울린 기록 <span class="muted" style="font-weight:normal">(서버가 보낸 시각)</span></h3>
      ${(logs || []).map((l) => `<div class="muted">${new Date(l.fired_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} · 기기 ${l.devices}대 중 ${l.sent}대 성공${l.detail ? " · " + esc(l.detail.slice(0, 80)) : ""}</div>`).join("") || `<p class="muted">아직 없음</p>`}
    </div>
    <div class="card">
      <p class="muted">${esc(user.email)} · 앱 판 <b>2026-11-27 알림음판</b></p>
      <div class="row"><button class="btn ghost" id="logout">로그아웃</button><button class="btn ghost" id="pw">비밀번호 바꾸기</button></div>
    </div>`;
  if (st.ok) {
    $("#p-on").onclick = async () => { try { await subscribePush(); toast("등록했습니다. 앱을 닫아도 알람이 옵니다."); render(); } catch (e) { toast(e.message, "bad"); } };
    $("#p-test").onclick = async () => {
      try {
        await saveItem({ title: "시험 알림", memo: "이 알림이 오면 준비 끝입니다. [완료] 를 누르면 다시 오지 않습니다.", due_at: new Date(Date.now() + 20000).toISOString(), repeat: "none", repeat_days: [], status: "todo", notify: true });
        toast("1분 안에 시험 알림이 옵니다. 앱을 닫아 두고 기다려 보세요."); await loadAll();
      } catch (e) { toast(e.message, "bad"); }
    };
  }
  main.querySelectorAll("[data-dev]").forEach((b) => b.onclick = async () => { if (!confirm("이 기기를 알림에서 뺄까요?")) return; await sb.from("sec_push_subscriptions").delete().eq("id", b.dataset.dev); render(); });
  $("#logout").onclick = async () => { await sb.auth.signOut(); };
  $("#pw").onclick = async () => {
    const p = prompt("새 비밀번호 (6자 이상)"); if (!p || p.length < 6) return;
    const { error } = await sb.auth.updateUser({ password: p }); toast(error ? "바꾸지 못했습니다: " + error.message : "비밀번호를 바꿨습니다.", error ? "bad" : "good");
  };
}

// ── 앱이 열려 있을 때의 알람 (깜빡임 · 소리 · 진동) ────────────
// 알림음 '삐' (2026-11-27 대표님 요청: "일정 왔어" 목소리는 없애고 처음처럼 알림음으로)
let audioCtx = null;
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const ctx = audioCtx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
    o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(0.4, t); g.gain.exponentialRampToValueAtTime(0.01, t + 0.35); o.start(t); o.stop(t + 0.4);
  } catch { /* 소리를 못 내는 환경 */ }
}
// 브라우저는 화면을 한 번 만진 뒤에야 소리를 허락하므로, 처음 만질 때 소리 장치를 열어 둡니다
document.addEventListener("pointerdown", () => {
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume().catch(() => {}); } catch { /* 소리를 못 내는 환경 */ }
}, { once: true, capture: true });
// ★ 2026-11-23 대표님 요청: 한 번 울릴 때 소리·진동을 3번 연속. 같은 값이 sw.js 에도 있습니다 (RING_TIMES · RING_GAP_MS).
const RING_TIMES = 3;
const RING_GAP_MS = 3000;
let ringTimer = null;
// 앱이 뒤에 숨어 있으면 휴대폰 알림이 대신 울리므로 내지 않습니다 (두 번 울리지 않게). 처리하면 남은 울림은 멈춥니다(stopFlash).
function ringRow(left = RING_TIMES) {
  clearTimeout(ringTimer);
  if (document.hidden) return;
  beep(); if (navigator.vibrate) navigator.vibrate(VIBRATE);
  if (left > 1) ringTimer = setTimeout(() => ringRow(left - 1), RING_GAP_MS);
}
// ★ 소리·진동은 울릴 때마다 3번, 화면 깜빡임은 20초. 고치지 않으면 서버가 10분 뒤, 그 뒤로는 1시간마다 보냅니다 (2026-11-04).
let flashStop = null;
function startFlash() {
  document.body.classList.add("flash");
  clearInterval(flashTimer); clearTimeout(flashStop);
  ringRow();
  flashStop = setTimeout(stopFlash, FLASH_SECONDS * 1000);
}
function stopFlash() { document.body.classList.remove("flash"); clearInterval(flashTimer); clearTimeout(flashStop); clearTimeout(ringTimer); flashTimer = null; }

function showAlarm(it, fromPush = false, ring = 1) {
  ringing.add(it.id);
  const box = $("#alarm-modal");
  box.classList.remove("hidden");
  box.innerHTML = `<div class="box">
    <h2>⏰ ${esc(it.title)}${ring > 1 ? ` <small>(다시 알림)</small>` : ""}</h2>
    <div class="m">${esc(it.memo || whenText(it.due_at))}</div>
    ${isTrain(it) ? `<a class="btn" href="${korailLink()}" style="display:flex;margin-bottom:8px">코레일톡 열어 결제하기</a>` : ""}
    <div class="btns">
      <button class="btn" data-a="done">완료</button>
      <button class="btn ghost" data-a="doing">진행 중 (날짜 바꾸기)</button>
      <button class="btn ghost" data-a="closed">마감</button>
      <button class="btn ghost" data-a="later">1시간 뒤 다시</button>
    </div>
    <p class="muted" style="margin:10px 0 0">${fromPush ? "알림에서 열었습니다." : "지금 시각이 되어 울립니다."} <b>${nagNotice(ring)}.</b></p>
  </div>`;
  // 같은 회차·같은 차례는 한 번만 울립니다 (앱 자체 확인과 서버 푸시가 겹쳐도 소리 한 번)
  const key = `${it.id}|${it.due_at}|${ring}`;
  if (!fromPush && !rangKeys.has(key)) { rangKeys.add(key); startFlash(); }
  box.onclick = async (e) => {
    const b = e.target.closest("button[data-a]"); if (!b) return;
    const a = b.dataset.a;
    try {
      if (a === "doing") { stopFlash(); return openSnooze(it, true); }
      // ★ 반복 알람의 [완료] 는 "오늘 것 끝" — 다음 회차로 넘기고 계속 예정 (plan.js afterAction)
      const patch = afterAction(a, it, new Date());
      await updateItem(it.id, patch);
      box.classList.add("hidden"); stopFlash(); ringing.delete(it.id);
      await loadAll(); render();
      toast(a === "done" && patch.status === "todo" ? "완료. 다음은 " + whenText(patch.due_at) + " 에 울립니다." : "처리했습니다.");
    } catch (err) { toast("처리하지 못했습니다: " + err.message, "bad"); }
  };
}
const rungFor = {}; // id → 마지막으로 울린 서버 발송 시각 (다시 알림을 PC 에서도 울리기 위해)
// ★ 2026-11-27 대표님 요청: 알림이 울린 뒤 앱을 열면 확인한 것 — 앱을 연(화면에 띄운) 시각 전에 울린 알람은 창만 띄우고 다시 울리지 않습니다
let openedAt = Date.now();
async function checkDue() {
  if (!user) return;
  const now = Date.now();
  for (const it of items) {
    if (!it.due_at || it.notify === false || (it.status !== "todo" && it.status !== "doing")) continue;
    const t = new Date(it.due_at).getTime();
    // 지금 시각 5분 안에 든 것만 울립니다 (오래 지난 것은 목록의 '지난 일정' 으로).
    // next_fire_at 이 비었으면 이미 고친 것 — 다시 울리지 않습니다.
    if (it.next_fire_at && t <= now && now - t < 5 * 60000 && !ringing.has(it.id)) { rungFor[it.id] = it.last_fired_at || null; showAlarm(it, rangBefore(it, openedAt)); return; }
    // ★ 서버가 다시 알렸으면(10분 뒤 · 1시간마다) 푸시가 안 오는 기기(PC 등)에서도 여기서 다시 웁니다.
    const fired = it.last_fired_at ? new Date(it.last_fired_at).getTime() : 0;
    if (fired && now - fired < 90000 && rungFor[it.id] !== it.last_fired_at) {
      rungFor[it.id] = it.last_fired_at;
      showAlarm(it, rangBefore(it, openedAt), ringFromTimes(it)); return;
    }
  }
}
async function handleHash() {
  const m = location.hash.match(/alarm=([0-9a-f-]+)(?:&do=(\w+))?/);
  if (!m) return;
  history.replaceState(null, "", location.pathname);
  await loadAll();
  const it = items.find((x) => x.id === m[1]);
  if (!it) return;
  if (m[2] === "done") { const p = afterAction("done", it, new Date()); await updateItem(it.id, p); await loadAll(); render(); return toast(p.status === "todo" ? "완료. 다음은 " + whenText(p.due_at) + " 에 울립니다." : "완료로 표시했습니다."); }
  if (m[2] === "snooze") { await updateItem(it.id, afterAction("later", it, new Date())); await loadAll(); render(); return toast("1시간 뒤로 미뤘습니다."); }
  showAlarm(it, true, ringFromTimes(it));
}

// ── 시작 ──────────────────────────────────────────────
async function boot() {
  if ("serviceWorker" in navigator) {
    // ★ 2026-11-01: 새 판을 올리면 앱을 열 때 바로 받게 — sw.js 를 기억해 두지 않고, 새 서비스워커가 들어오면 한 번 새로고침
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloaded || editing || trainForm || writingDiary()) return;
      reloaded = true; location.reload();
    });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => null); });
    }).catch(() => null);
  }
  sb.auth.onAuthStateChange(async (_ev, session) => {
    user = session?.user || null;
    if (!user) return renderAuth();
    $("#sub").textContent = "업무지시 · 알람 · 캘린더 · 일기장";
    loadDrafts();
    await loadAll(); refresh(); await handleHash(); checkDue();
  });
  const { data } = await sb.auth.getSession();
  if (!data.session) renderAuth();
  setInterval(async () => { if (user && !editing) { await loadAll(); if (tab !== "settings") refresh(); checkDue(); } }, 30000);
  window.addEventListener("hashchange", handleHash);
  // 서비스워커가 푸시를 받았을 때 — 앱이 열려 있으면 여기서도 소리·진동·깜빡임 (2026-09-15 대표님 요청 "진동과 소리 같이")
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", async (e) => {
    if (!e.data || e.data.type !== "alarm" || !user) return;
    await loadAll();
    const it = items.find((x) => x.id === e.data.item_id);
    // 예전 판 서버가 같은 알림을 여러 번(pulse) 보내더라도 앱은 첫 번째에만 울립니다.
    if ((e.data.pulse || 1) > 1 && it && ringing.has(it.id)) return;
    // 앱이 뒤에 숨어 있을 때 온 알림은 휴대폰 알림이 울렸으므로 앱은 나중에 열려도 다시 울리지 않습니다
    if (it) { rungFor[it.id] = it.last_fired_at || null; showAlarm(it, document.hidden, e.data.ring || 1); } // 다시 알림이면 한 번 더 울립니다
    else ringRow();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) return; openedAt = Date.now(); if (writingDiary() && lastDay !== ymd(new Date())) document.activeElement.blur(); if (user) { loadAll().then(() => { refresh(); checkDue(); }); } });
}
boot();
