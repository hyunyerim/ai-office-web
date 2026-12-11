/* AI 비서실 대시보드 (정적, 빌드 없음)
 * - Google 로그인 → 24시간 세션(sessionStorage에만 저장)
 * - 탭1 비서실 지시: 대상(뮤즈/피클) 선택 → 1회 질문 → 25초 폴링 → 화면에 뜨면 즉시 ack
 * - 탭2 에이전트 채팅방: 28초 피드 동기화, 1회 질문 / 자동 회의(4·6·8턴) 토글
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "");

  var SESSION_KEY = "ai_office_session_v1";
  var TURNS_KEY = "ai_office_meeting_turns";
  var MODE_KEY = "ai_office_composer_mode";
  var MINE_KEY = "ai_office_my_messages_v1";
  var THREADS_KEY = "ai_office_threads_v1";

  var POLL_OFFICE_MS = 25000;
  var POLL_ROOM_MS = 28000;

  // source → 화자 / 화자 키 → 표시 정보
  var ROLE = {
    web: { key: "muse", name: "뮤즈", avatar: "✨" },
    "agent-room": { key: "muse", name: "뮤즈", avatar: "✨" },
    pickle: { key: "pickle", name: "피클", avatar: "🥒" },
  };
  var ROLES = {
    muse: { key: "muse", name: "뮤즈", avatar: "✨" },
    pickle: { key: "pickle", name: "피클", avatar: "🥒" },
  };

  var state = {
    token: null,
    email: "",
    tab: "office",
    officeTarget: "web",
    roomTarget: "web",
    mode: "single",
    turns: 4,
    myIds: {},
    myText: {},
    acked: {},
    threads: [],
    feed: [],
    timers: { office: null, room: null },
    sending: false,
    lastSync: null,
  };

  // ------------------------------------------------------------------ utils
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function store(key, value) {
    try {
      if (value === undefined) {
        var raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      }
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* 저장 불가(사생활 보호 모드 등)면 메모리만 사용 */
    }
    return null;
  }

  function sessionStore(key, value) {
    try {
      if (value === undefined) {
        var raw = window.sessionStorage.getItem(key);
        return raw ? JSON.parse(raw) : null;
      }
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {}
    return null;
  }

  function sessionClear(key) {
    try {
      window.sessionStorage.removeItem(key);
    } catch (err) {}
  }

  var toastTimer = null;
  function toast(message) {
    var node = $("toast");
    node.textContent = message;
    node.classList.remove("hidden");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      node.classList.add("hidden");
    }, 3200);
  }

  function hhmm(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function ApiError(status, message) {
    this.status = status;
    this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);

  // -------------------------------------------------------------------- API
  function api(path, opts) {
    opts = opts || {};
    if (!RELAY) return Promise.reject(new ApiError(0, "RELAY_URL이 설정되지 않았습니다."));
    var url = RELAY + path;
    if (opts.params) {
      var query = new URLSearchParams();
      Object.keys(opts.params).forEach(function (k) {
        var v = opts.params[k];
        if (v !== undefined && v !== null && v !== "") query.append(k, v);
      });
      var qs = query.toString();
      if (qs) url += "?" + qs;
    }
    var headers = { Accept: "application/json" };
    if (state.token) headers.Authorization = "Bearer " + state.token;
    var init = { method: opts.method || "GET", headers: headers, mode: "cors", cache: "no-store" };
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    return fetch(url, init)
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (res.status === 401) {
              logout("세션이 만료되었습니다. 다시 로그인해 주세요.");
              throw new ApiError(401, "로그인이 필요합니다.");
            }
            if (res.status === 429) {
              var retry = res.headers.get("Retry-After") || "잠시";
              throw new ApiError(429, "요청이 너무 잦습니다. " + retry + "초 뒤에 다시 확인합니다.");
            }
            if (!res.ok) {
              var msg = data.message || data.detail || "오류 " + res.status;
              if (Array.isArray(msg)) {
                msg = msg
                  .map(function (item) {
                    return item && item.msg ? item.msg : String(item);
                  })
                  .join(", ");
              }
              throw new ApiError(res.status, msg);
            }
            return data;
          });
      })
      .catch(function (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(
          0,
          "릴레이에 연결하지 못했습니다. Render 무료 인스턴스가 잠들었을 수 있어요 — 잠시 뒤 다시 시도합니다."
        );
      });
  }

  // ------------------------------------------------------------- login flow
  function showScreen(which) {
    $("screen-login").classList.toggle("hidden", which !== "login");
    $("screen-app").classList.toggle("hidden", which !== "app");
  }

  function loginNotice(text, isError) {
    var box = $("login-notice");
    if (!text) {
      box.classList.add("hidden");
      box.textContent = "";
      return;
    }
    box.textContent = text;
    box.classList.toggle("error", !!isError);
    box.classList.remove("hidden");
  }

  function showLogin() {
    showScreen("login");
    if (!RELAY || !CLIENT_ID) {
      loginNotice(
        "설정이 아직 비어 있습니다.\n" +
          "config.js 의 GOOGLE_CLIENT_ID 와 RELAY_URL 을 채운 뒤 새로고침해 주세요.\n\n" +
          "· GOOGLE_CLIENT_ID: Google Cloud Console → OAuth 클라이언트 ID(웹)\n" +
          "· RELAY_URL: Render 웹 서비스 주소 (예: https://ai-office-relay.onrender.com)",
        false
      );
      return;
    }
    loginNotice("");
    mountGoogleButton();
  }

  function mountGoogleButton() {
    var attempts = 0;
    var slot = $("gsi-button");
    slot.innerHTML = "";
    function tryMount() {
      attempts += 1;
      var g = window.google && window.google.accounts && window.google.accounts.id;
      if (!g) {
        if (attempts < 60) {
          setTimeout(tryMount, 250);
        } else {
          loginNotice("Google 로그인 스크립트를 불러오지 못했습니다. 네트워크나 광고 차단을 확인해 주세요.", true);
        }
        return;
      }
      g.initialize({
        client_id: CLIENT_ID,
        callback: onGoogleCredential,
        ux_mode: "popup",
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      g.renderButton(slot, {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "left",
        width: 280,
      });
    }
    tryMount();
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    loginNotice("");
    api("/api/auth/google", { method: "POST", body: { id_token: response.credential } })
      .then(function (data) {
        var session = {
          token: data.token,
          email: data.email,
          exp: data.expires_at,
          saved_at: Date.now(),
        };
        sessionStore(SESSION_KEY, session);
        state.token = session.token;
        state.email = session.email;
        enterApp();
      })
      .catch(function (err) {
        loginNotice("로그인하지 못했습니다: " + err.message, true);
      });
  }

  function logout(message) {
    stopPolling();
    sessionClear(SESSION_KEY);
    state.token = null;
    state.email = "";
    state.feed = [];
    showLogin();
    if (message) loginNotice(message, true);
  }

  function restoreSession() {
    var session = sessionStore(SESSION_KEY);
    if (!session || !session.token) return false;
    var now = Math.floor(Date.now() / 1000);
    if (!session.exp || session.exp <= now) {
      sessionClear(SESSION_KEY);
      return false;
    }
    state.token = session.token;
    state.email = session.email || "";
    return true;
  }

  // ------------------------------------------------------------- app shell
  function enterApp() {
    showScreen("app");
    loadLocal();
    renderUser();
    applyMode();
    switchTab(state.tab, true);
    startPolling();
    syncNow();
  }

  function renderUser() {
    $("user-email").textContent = state.email || "";
  }

  function switchTab(tab, silent) {
    state.tab = tab === "room" ? "room" : "office";
    var isOffice = state.tab === "office";
    $("tab-office").classList.toggle("hidden", !isOffice);
    $("tab-room").classList.toggle("hidden", isOffice);
    $("tab-button-office").classList.toggle("active", isOffice);
    $("tab-button-office").setAttribute("aria-selected", isOffice ? "true" : "false");
    $("tab-button-room").classList.toggle("active", !isOffice);
    $("tab-button-room").setAttribute("aria-selected", isOffice ? "false" : "true");
    if (!silent) syncNow();
  }

  // ------------------------------------------------------------ local state
  function loadLocal() {
    state.myIds = store(MINE_KEY) || {};
    loadMyText();
    var threads = store(THREADS_KEY);
    state.threads = Array.isArray(threads) ? threads : [];
    var turns = sessionStore(TURNS_KEY);
    state.turns = [4, 6, 8].indexOf(turns) >= 0 ? turns : 4;
    var mode = sessionStore(MODE_KEY);
    state.mode = mode === "meeting" ? "meeting" : "single";
    renderThreads();
    renderRoom();
    applyMode();
  }

  function rememberMine(id, text) {
    state.myIds[id] = true;
    if (text) state.myText[id] = text;
    store(MINE_KEY, state.myIds);
    store(MINE_KEY + "_text", state.myText);
  }

  function loadMyText() {
    var saved = store(MINE_KEY + "_text");
    if (saved && typeof saved === "object") state.myText = saved;
  }

  function persistThreads() {
    store(THREADS_KEY, state.threads);
  }

  // --------------------------------------------------------------- polling
  function startPolling() {
    stopPolling();
    state.timers.office = setInterval(function () {
      if (!document.hidden) pollOffice();
    }, POLL_OFFICE_MS);
    state.timers.room = setInterval(function () {
      if (!document.hidden) pollRoom();
    }, POLL_ROOM_MS);
  }

  function stopPolling() {
    if (state.timers.office) clearInterval(state.timers.office);
    if (state.timers.room) clearInterval(state.timers.room);
    state.timers.office = null;
    state.timers.room = null;
  }

  function syncNow() {
    pollFeed()
      .then(function () {
        pollOffice(true);
        pollRoom(true);
      })
      .catch(function (err) {
        if (err.status !== 401) setRoomStatus(err.message);
      });
  }

  var feedInFlight = null;
  function pollFeed() {
    if (feedInFlight) return feedInFlight;
    feedInFlight = api("/api/agent-chat/feed", { params: { limit: 100 } })
      .then(function (data) {
        state.feed = Array.isArray(data.items) ? data.items : [];
        state.lastSync = new Date();
        return state.feed;
      })
      .finally(function () {
        feedInFlight = null;
      });
    return feedInFlight;
  }

  function ackIds(ids) {
    var pending = (ids || []).filter(function (id) {
      return id && !state.acked[id];
    });
    if (!pending.length) return Promise.resolve();
    pending.forEach(function (id) {
      state.acked[id] = true;
    });
    return api("/api/muse-chat/ack", { method: "POST", body: { ids: pending } }).catch(function () {
      pending.forEach(function (id) {
        delete state.acked[id];
      });
    });
  }

  // ---------------------------------------------------------------- tab 1
  function renderThreads() {
    var list = $("office-threads");
    list.innerHTML = "";
    var sorted = state.threads.slice().sort(function (a, b) {
      return String(a.created_at).localeCompare(String(b.created_at));
    });
    sorted.forEach(function (thread) {
      var role = ROLE[thread.target] || ROLE.web;
      var card = el("li", "thread-card");

      var top = el("div", "thread-top");
      var who = el("span", "thread-who " + role.key);
      who.appendChild(el("span", "", role.avatar));
      who.appendChild(el("span", "", role.name));
      top.appendChild(who);
      var meta = el("span", "", hhmm(thread.created_at) + (thread.status === "done" ? " · 답변" : " · 대기"));
      top.appendChild(meta);
      card.appendChild(top);

      card.appendChild(el("p", "thread-q", thread.message));

      if (thread.status === "done" && thread.reply) {
        card.appendChild(el("div", "thread-a", thread.reply));
      } else {
        card.appendChild(el("div", "thread-a pending", "답변을 기다리는 중…"));
      }
      list.appendChild(card);
    });
    $("office-empty").classList.toggle("hidden", state.threads.length > 0);
    updateOfficeStatus();
  }

  function updateOfficeStatus() {
    var waiting = state.threads.filter(function (t) {
      return t.status !== "done";
    }).length;
    var node = $("office-status");
    node.textContent = waiting ? "답변 대기 " + waiting + "건" : "대기 없음";
    node.classList.toggle("live", waiting > 0);
  }

  function pollOffice(force) {
    if (!state.token) return;
    if (!force && state.tab !== "office") return;
    pollFeed()
      .then(function (items) {
        var byId = {};
        items.forEach(function (item) {
          byId[item.id] = item;
        });
        var changed = false;
        state.threads.forEach(function (thread) {
          var item = byId[thread.id];
          if (!item) return;
          if (item.status === "done" && thread.status !== "done") {
            thread.status = "done";
            thread.reply = item.reply;
            thread.replied_at = item.replied_at;
            changed = true;
          }
          if (item.status === "pending" && thread.status !== "pending") {
            thread.status = "pending";
            thread.reply = null;
            changed = true;
          }
        });
        if (changed) {
          persistThreads();
          renderThreads();
        }
        var ackable = state.threads
          .filter(function (t) {
            return t.status === "done" && !state.acked[t.id];
          })
          .map(function (t) {
            return t.id;
          });
        return ackIds(ackable);
      })
      .catch(function (err) {
        if (err.status !== 401) updateOfficeStatus();
      });
  }

  function sendOffice(event) {
    if (event) event.preventDefault();
    var input = $("office-input");
    var text = input.value.trim();
    if (!text || state.sending) return;
    var target = state.officeTarget;
    state.sending = true;
    $("office-send").disabled = true;
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, source: target, meeting_turns: 1 },
    })
      .then(function (data) {
        var item = data.item;
        rememberMine(item.id, text);
        state.threads.push({
          id: item.id,
          message: text,
          target: target,
          created_at: item.created_at,
          status: "pending",
          reply: null,
          replied_at: null,
        });
        persistThreads();
        input.value = "";
        renderThreads();
        toast((ROLE[target] || ROLE.web).name + "에게 지시를 보냈습니다.");
        setTimeout(function () {
          pollOffice(true);
        }, 2500);
      })
      .catch(function (err) {
        toast(err.message);
      })
      .finally(function () {
        state.sending = false;
        $("office-send").disabled = false;
      });
  }

  function setOfficeTarget(target) {
    state.officeTarget = target === "pickle" ? "pickle" : "web";
    Array.prototype.forEach.call(document.querySelectorAll("#tab-office .target-pill"), function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-target") === state.officeTarget);
    });
    $("office-input").placeholder =
      state.officeTarget === "pickle"
        ? "피클에게 한 번 지시하세요 (실행·브라우저·메일)"
        : "뮤즈에게 한 번 물어보세요 (기획·아이디어)";
  }

  // ---------------------------------------------------------------- tab 2
  function displayText(item) {
    if (state.myText[item.id]) return state.myText[item.id];
    var text = String(item.message || "");
    var match = /^\[자동 회의 \d+\/\d+\]\s*([^\n]*)/.exec(text);
    if (match) return (match[1] || "").trim();
    return text;
  }

  function roleOf(source) {
    return ROLE[source] || ROLE.web;
  }

  function bubbleRow(roleKey, text, opts) {
    opts = opts || {};
    var row = el("div", "msg-row" + (roleKey === "me" ? " me" : ""));

    var role = ROLES[roleKey] || ROLES.muse;
    if (roleKey !== "me") {
      row.appendChild(el("div", "avatar " + role.key, role.avatar));
    }

    var stack = el("div", "msg-stack");
    if (roleKey !== "me") {
      var tag = el("div", "name-tag");
      tag.appendChild(el("span", "", role.name));
      if (opts.turn) {
        tag.appendChild(el("span", "badge-turn", "회의 " + opts.turn.n + "/" + opts.turn.max));
      }
      if (opts.time) tag.appendChild(el("span", "", hhmm(opts.time)));
      stack.appendChild(tag);
    }
    var bubble = el("div", "bubble " + (roleKey === "me" ? "me" : roleKey), text);
    if (opts.pending) bubble.classList.add("pending");
    stack.appendChild(bubble);

    if (roleKey === "me" && opts.time) {
      var time = el("div", "name-tag", hhmm(opts.time));
      time.style.margin = "4px 2px 0";
      stack.appendChild(time);
    }
    row.appendChild(stack);
    return row;
  }

  function relayBadge(item) {
    var role = roleOf(item.source);
    var wrap = el("div", "relay-badge");
    var label =
      "🤝 회의 " +
      item.turn_index +
      "/" +
      item.max_turns +
      " · " +
      role.name +
      " AI에게 전달 중";
    wrap.appendChild(el("span", "", label));
    return wrap;
  }

  function renderRoom() {
    var container = $("chat-feed");
    var stick = isNearBottom(container);
    container.innerHTML = "";
    var items = state.feed.slice();

    items.forEach(function (item) {
      var isMeeting = !!item.meeting_id && Number(item.max_turns) > 1;
      var turn = isMeeting ? { n: item.turn_index, max: item.max_turns } : null;

      // 2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지로 접는다.
      // 1턴(회의 시작)과 1회 질문은 나의 지시 말풍선이다.
      if (isMeeting && Number(item.turn_index) >= 2) {
        container.appendChild(relayBadge(item));
      } else {
        container.appendChild(bubbleRow("me", displayText(item), { time: item.created_at }));
      }

      if (item.status === "done" && item.reply) {
        var role = roleOf(item.source);
        container.appendChild(bubbleRow(role.key, item.reply, { turn: turn, time: item.replied_at }));
      } else if (item.status === "pending" && !isMeeting) {
        container.appendChild(
          bubbleRow(roleOf(item.source).key, "답변을 기다리는 중…", { pending: true })
        );
      }
    });

    $("chat-empty").classList.toggle("hidden", items.length > 0);

    var pendingItems = items.filter(function (item) {
      return item.status === "pending";
    });
    var stamp = state.lastSync ? hhmm(state.lastSync.toISOString()) : "";
    if (pendingItems.length) {
      var waitingRole = roleOf(pendingItems[pendingItems.length - 1].source);
      setRoomStatus("다음 답변을 기다려요 · " + waitingRole.name + (stamp ? " · " + stamp + " 확인" : ""));
    } else if (state.lastSync) {
      setRoomStatus("모두 답변했습니다 · " + stamp + " 확인");
    } else {
      setRoomStatus("28초마다 새 소식을 확인합니다.");
    }

    ackIds(
      items
        .filter(function (item) {
          return item.status === "done" && !state.acked[item.id];
        })
        .map(function (item) {
          return item.id;
        })
    );

    if (stick) container.scrollTop = container.scrollHeight;
  }

  function isNearBottom(node) {
    if (!node) return true;
    return node.scrollHeight - node.scrollTop - node.clientHeight < 120;
  }

  function setRoomStatus(text) {
    $("room-status").textContent = text;
  }

  function pollRoom(force) {
    if (!state.token) return;
    if (!force && state.tab !== "room") return;
    pollFeed()
      .then(function () {
        renderRoom();
      })
      .catch(function (err) {
        if (err.status !== 401) setRoomStatus(err.message);
      });
  }

  function applyMode() {
    var meeting = state.mode === "meeting";
    $("mode-single").classList.toggle("active", !meeting);
    $("mode-meeting").classList.toggle("active", meeting);
    $("turn-pills").classList.toggle("hidden", !meeting);
    $("room-target").classList.toggle("hidden", meeting);
    Array.prototype.forEach.call(document.querySelectorAll("#turn-pills .pill"), function (btn) {
      btn.classList.toggle("active", Number(btn.getAttribute("data-turns")) === state.turns);
    });
    Array.prototype.forEach.call(document.querySelectorAll("#room-target .mini-pill"), function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-target") === state.roomTarget);
    });

    var hint = $("mode-hint");
    var input = $("room-input");
    var target = (ROLE[state.roomTarget] || ROLE.web).name;
    if (meeting) {
      hint.textContent =
        state.turns + "턴 · 뮤즈 → 피클 → 뮤즈 … 마지막 턴에서 끝납니다";
      input.placeholder = state.turns + "턴 회의 주제나 지시를 입력하세요";
    } else {
      hint.textContent = "1회 질문 · 한 번 묻고 한 번 답합니다";
      input.placeholder = target + "에게 한 번 " + (state.roomTarget === "pickle" ? "지시" : "질문") + "하세요";
    }
  }

  function sendRoom() {
    var input = $("room-input");
    var text = input.value.trim();
    if (!text || state.sending) return;
    var body;
    if (state.mode === "meeting") {
      body = { message: text, meeting_turns: state.turns };
    } else {
      body = { message: text, source: state.roomTarget, meeting_turns: 1 };
    }
    state.sending = true;
    $("room-send").disabled = true;
    api("/api/muse-chat/send", { method: "POST", body: body })
      .then(function (data) {
        var item = data.item;
        rememberMine(item.id, text);
        input.value = "";
        autoGrow(input);
        state.feed.push(item);
        renderRoom();
        if (state.mode === "meeting") {
          toast(
            item.max_turns + "턴 회의를 시작했습니다. 다음은 " + roleOf(item.source).name + " 차례입니다."
          );
        } else {
          toast(roleOf(item.source).name + "에게 보냈습니다.");
        }
        setTimeout(function () {
          pollRoom(true);
        }, 2500);
      })
      .catch(function (err) {
        toast(err.message);
      })
      .finally(function () {
        state.sending = false;
        $("room-send").disabled = false;
      });
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(120, Math.max(42, textarea.scrollHeight)) + "px";
  }

  // --------------------------------------------------------------- bindings
  function bind() {
    $("btn-logout").addEventListener("click", function () {
      logout("로그아웃했습니다.");
    });

    $("tab-button-office").addEventListener("click", function () {
      switchTab("office");
    });
    $("tab-button-room").addEventListener("click", function () {
      switchTab("room");
    });

    $("office-form").addEventListener("submit", sendOffice);
    Array.prototype.forEach.call(document.querySelectorAll("#tab-office .target-pill"), function (btn) {
      btn.addEventListener("click", function () {
        setOfficeTarget(btn.getAttribute("data-target"));
      });
    });

    $("mode-single").addEventListener("click", function () {
      state.mode = "single";
      sessionStore(MODE_KEY, state.mode);
      applyMode();
    });
    $("mode-meeting").addEventListener("click", function () {
      state.mode = "meeting";
      sessionStore(MODE_KEY, state.mode);
      applyMode();
    });
    Array.prototype.forEach.call(document.querySelectorAll("#turn-pills .pill"), function (btn) {
      btn.addEventListener("click", function () {
        state.turns = Number(btn.getAttribute("data-turns")) || 4;
        sessionStore(TURNS_KEY, state.turns);
        applyMode();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll("#room-target .mini-pill"), function (btn) {
      btn.addEventListener("click", function () {
        state.roomTarget = btn.getAttribute("data-target") === "pickle" ? "pickle" : "web";
        applyMode();
      });
    });

    $("room-send").addEventListener("click", sendRoom);
    $("room-input").addEventListener("input", function (event) {
      autoGrow(event.target);
    });
    $("room-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });
    $("office-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        sendOffice(event);
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.token) syncNow();
    });
  }

  // ------------------------------------------------------------------- boot
  function boot() {
    bind();
    loadLocal();
    var restored = restoreSession();
    if (restored) {
      showScreen("app");
      api("/api/auth/me")
        .then(function (me) {
          if (me && me.email) state.email = me.email;
          enterApp();
        })
        .catch(function (err) {
          if (err.status !== 401) enterApp();
        });
    } else {
      showLogin();
    }
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
