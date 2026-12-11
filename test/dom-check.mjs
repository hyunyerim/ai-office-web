/* 대시보드 로직 점검용 헤드리스 하네스 (개발용, 배포에는 영향 없음)
 *
 * 브라우저 없이 app.js 를 실행하기 위해 최소 DOM 스텁을 붙인다.
 * 실제 릴레이 서버에 붙어 로그인 복원 → 피드 렌더 → 모드 토글 → 1회 질문 전송을 확인한다.
 *
 * 사용:
 *   RELAY_URL=http://127.0.0.1:8799 SESSION_TOKEN=... node test/dom-check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert";

const HERE = path.dirname(new URL(import.meta.url).pathname);

// ------------------------------------------------------------------ DOM stub
class ClassList {
  constructor(el) {
    this.el = el;
    this.set = new Set();
  }
  _sync() {
    this.el._class = [...this.set].join(" ");
  }
  add(...names) {
    names.forEach((n) => n && this.set.add(n));
    this._sync();
  }
  remove(...names) {
    names.forEach((n) => this.set.delete(n));
    this._sync();
  }
  toggle(name, force) {
    if (force === undefined) {
      this.set.has(name) ? this.set.delete(name) : this.set.add(name);
    } else if (force) this.set.add(name);
    else this.set.delete(name);
    this._sync();
  }
  contains(name) {
    return this.set.has(name);
  }
}

class Element {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this._text = "";
    this._class = "";
    this.classList = new ClassList(this);
    this.style = {};
    this.attrs = {};
    this.listeners = {};
    this.value = "";
    this.placeholder = "";
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientHeight = 0;
  }
  get className() {
    return this._class;
  }
  set className(value) {
    this._class = String(value || "");
    this.classList.set = new Set(this._class.split(/\s+/).filter(Boolean));
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    if (this.children.length) return this.children.map((c) => c.textContent).join(" ");
    return this._text;
  }
  set innerHTML(value) {
    this.children = [];
    this._text = "";
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  click() {
    const event = { target: this, preventDefault() {}, key: "", shiftKey: false, isComposing: false };
    (this.listeners.click || []).forEach((handler) => handler(event));
  }
  submit() {
    const event = { target: this, preventDefault() {} };
    (this.listeners.submit || []).forEach((handler) => handler(event));
  }
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

const byId = new Map();
function node(id) {
  if (!byId.has(id)) byId.set(id, new Element("div"));
  return byId.get(id);
}

// querySelectorAll 이 쓰는 목록들
const officeTargets = [new Element("button"), new Element("button")];
officeTargets[0].className = "target-pill active";
officeTargets[0].setAttribute("data-target", "web");
officeTargets[1].className = "target-pill";
officeTargets[1].setAttribute("data-target", "pickle");
const turnPills = [4, 6, 8].map((n, i) => {
  const b = new Element("button");
  b.className = "pill" + (i === 0 ? " active" : "");
  b.setAttribute("data-turns", String(n));
  return b;
});
const roomTargets = [new Element("button"), new Element("button")];
roomTargets[0].className = "mini-pill active";
roomTargets[0].setAttribute("data-target", "web");
roomTargets[1].className = "mini-pill";
roomTargets[1].setAttribute("data-target", "pickle");

const documentListeners = {};
const documentStub = {
  hidden: false,
  getElementById: (id) => node(id),
  createElement: (tag) => new Element(tag),
  addEventListener: (type, handler) => {
    (documentListeners[type] = documentListeners[type] || []).push(handler);
  },
  querySelectorAll: (selector) => {
    if (selector === "#tab-office .target-pill") return officeTargets;
    if (selector === "#turn-pills .pill") return turnPills;
    if (selector === "#room-target .mini-pill") return roomTargets;
    return [];
  },
};

globalThis.document = documentStub;
globalThis.window = globalThis;
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();
globalThis.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "client-abc.apps.googleusercontent.com",
  RELAY_URL: process.env.RELAY_URL || "",
};

// ------------------------------------------------------------------- run app
const source = fs.readFileSync(path.join(HERE, "..", "app.js"), "utf8");
new Function(source)();
(documentListeners.DOMContentLoaded || []).forEach((handler) => handler());

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function textOf(id) {
  return node(id).textContent;
}
function visible(id) {
  return !node(id).classList.contains("hidden");
}
function press(el) {
  el.click();
}

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(["PASS", name]);
  } catch (error) {
    results.push(["FAIL", name + " :: " + error.message]);
  }
}

const token = process.env.SESSION_TOKEN || "";
if (token) {
  globalThis.sessionStorage.setItem(
    "ai_office_session_v1",
    JSON.stringify({ token, email: "owner@example.com", exp: Math.floor(Date.now() / 1000) + 3600 })
  );
  // 세션을 넣은 뒤 다시 부팅한다.
  new Function(source)();
  (documentListeners.DOMContentLoaded || []).slice(-1).forEach((handler) => handler());
}

await sleep(2000);

check("로그인 세션 복원 시 앱 화면이 보인다", () => {
  assert.equal(visible("screen-app"), true, "앱 화면이 숨겨져 있음");
  assert.equal(visible("screen-login"), false, "로그인 화면이 남아 있음");
});

check("사용자 이메일 표시", () => {
  assert.match(textOf("user-email"), /owner@example\.com/);
});

press(node("tab-button-room"));
await sleep(1200);

check("채팅방: 내 지시 말풍선(주제만)", () => {
  assert.match(textOf("chat-feed"), /이사 준비 체크리스트/);
});

check("채팅방: 2턴 중계는 가운데 배지로 표시", () => {
  assert.match(textOf("chat-feed"), /🤝 회의 2\/4 · 피클 AI에게 전달 중/);
});

check("채팅방: 3턴 중계 배지", () => {
  assert.match(textOf("chat-feed"), /🤝 회의 3\/4 · 뮤즈 AI에게 전달 중/);
});

check("채팅방: 뮤즈·피클 답변이 말풍선으로 보인다", () => {
  assert.match(textOf("chat-feed"), /뮤즈 1턴/);
  assert.match(textOf("chat-feed"), /피클 2턴/);
});

check("채팅방: 대기 상태줄", () => {
  assert.match(textOf("room-status"), /다음 답변을 기다려요/);
});

check("기본 모드는 1회 질문", () => {
  assert.equal(node("turn-pills").classList.contains("hidden"), true);
});

press(node("mode-meeting"));
check("자동 회의 토글 → 턴 알약이 보인다", () => {
  assert.equal(node("turn-pills").classList.contains("hidden"), false);
  assert.match(textOf("mode-hint"), /4턴/);
});

press(turnPills[2]);
check("8턴 선택 반영", () => {
  assert.match(textOf("mode-hint"), /8턴/);
  assert.equal(JSON.parse(globalThis.sessionStorage.getItem("ai_office_meeting_turns")), 8);
  assert.match(node("room-input").placeholder, /8턴 회의/);
});

press(turnPills[0]);

// 채팅방에서 4턴 회의 시작 → 릴레이에 meeting_turns=4로 들어갔는지 확인
node("room-input").value = "핫딜 문구 회의 시작";
press(node("room-send"));
await sleep(1200);

async function feed() {
  const response = await fetch((process.env.RELAY_URL || "") + "/api/agent-chat/feed?limit=50", {
    headers: { Authorization: "Bearer " + process.env.SESSION_TOKEN },
  });
  return response.json();
}

const feedAfterSend = await feed();
const newest = feedAfterSend.items[feedAfterSend.items.length - 1];

check("회의 전송: meeting_turns=4, 첫 턴은 agent-room", () => {
  assert.equal(newest.max_turns, 4);
  assert.equal(newest.turn_index, 1);
  assert.equal(newest.source, "agent-room");
  assert.match(newest.meeting_id || "", /^[0-9a-f]{32}$/);
});

check("회의 전송: 내 말풍선이 바로 보인다", () => {
  assert.match(textOf("chat-feed"), /핫딜 문구 회의 시작/);
});

await sleep(600);
const feedAck = await feed();
check("답변한 항목은 화면에 뜨면 ack 처리된다", () => {
  const done = feedAck.items.filter((item) => item.status === "done" && item.meeting_id);
  assert.ok(done.length >= 2, "완료된 회의 턴이 부족함");
  assert.ok(done.every((item) => item.acked === true), "ack 되지 않은 항목이 있음");
});

press(node("tab-button-office"));
await sleep(300);
node("office-input").value = "내일 협의자료 뼈대 잡아 줘";
node("office-form").submit();
await sleep(1500);

check("비서실 지시: 새 스레드 카드가 생긴다", () => {
  assert.match(textOf("office-threads"), /내일 협의자료 뼈대 잡아 줘/);
  assert.match(textOf("office-threads"), /답변을 기다리는 중/);
});

press(node("btn-logout"));
check("로그아웃하면 로그인 화면으로 돌아간다", () => {
  assert.equal(visible("screen-login"), true);
  assert.equal(visible("screen-app"), false);
});

// 만료·위조 세션 → 401 → 로그아웃 화면 복귀
globalThis.sessionStorage.setItem(
  "ai_office_session_v1",
  JSON.stringify({ token: "forged.token", email: "owner@example.com", exp: Math.floor(Date.now() / 1000) + 3600 })
);
new Function(source)();
(documentListeners.DOMContentLoaded || []).slice(-1).forEach((handler) => handler());
await sleep(1500);

check("위조 세션이면 로그인 화면으로 돌아간다", () => {
  assert.equal(visible("screen-login"), true, "로그인 화면이 아님");
  assert.equal(visible("screen-app"), false, "앱 화면이 남아 있음");
  assert.match(textOf("login-notice"), /만료|로그인/);
});

const failed = results.filter((r) => r[0] === "FAIL");
results.forEach(([status, name]) => console.log(status + " · " + name));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
