/* AI 비서실 대시보드 — Google 로그인 + 비서실 지시 + 에이전트 채팅방
 *
 * 비밀값은 이 파일에 없습니다. config.js에는 Google 클라이언트 ID와
 * Render 주소만 들어갑니다. 세션 토큰은 sessionStorage에만 보관합니다.
 */
(function () {
  "use strict";

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var BASE_URL = String(CONFIG.relayBaseUrl || "").trim().replace(/\/+$/, "");
  var CLIENT_ID = String(CONFIG.googleClientId || "").trim();

  var STORAGE = {
    session: "aiOffice.session",
    meetingTurns: "aiOffice.meetingTurns",
    roomMode: "aiOffice.roomMode",
    cleared: "aiOffice.clearedIds",
    target: "aiOffice.deskTarget"
  };

  var POLL_DESK_MS = 25000;
  var POLL_ROOM_MS = 28000;
  var MEETING_TURNS = [4, 6, 8];
  var DESK_LIMIT = 30;

  var AUTHORS = {
    web: { name: "메타 뮤즈", cls: "muse", emoji: "🎼" },
    "agent-room": { name: "메타 뮤즈", cls: "muse", emoji: "🎼" },
    pickle: { name: "피클AI", cls: "pickle", emoji: "🥒" }
  };

  var state = {
    session: null,
    tab: "desk",
    deskTarget: "pickle",
    roomMode: "single",
    meetingTurns: 4,
    items: [],
    cleared: {},
    acked: {},
    syncing: null,
    deskTimer: null,
    roomTimer: null,
    unauthorizedHandled: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  /* ------------------------------------------------------------ 저장소 */

  function readJson(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (err) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* 사파리 프라이빗 모드 등 저장이 막힌 경우는 조용히 넘어갑니다 */
    }
  }

  function writeRaw(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (err) {
      /* ignore */
    }
  }

  function readRaw(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function removeKey(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (err) {
      /* ignore */
    }
  }

  function readSession() {
    var data = readJson(STORAGE.session, null);
    if (!data || !data.token) {
      return null;
    }
    return data;
  }

  function saveSession(data) {
    writeJson(STORAGE.session, data);
  }

  function clearSession() {
    removeKey(STORAGE.session);
  }

  /* --------------------------------------------------------------- API */

  function ApiError(message, status, retryAfter) {
    var error = new Error(message);
    error.status = status || 0;
    error.retryAfter = retryAfter || null;
    return error;
  }

  function detailText(detail) {
    if (!detail) {
      return "";
    }
    if (typeof detail === "string") {
      return detail;
    }
    if (Array.isArray(detail)) {
      return detail
        .map(function (entry) {
          if (entry && entry.msg) {
            return entry.msg;
          }
          return String(entry);
        })
        .join(" · ");
    }
    return "요청을 처리하지 못했어요.";
  }

  function api(path, options) {
    options = options || {};
    var headers = { "Content-Type": "application/json" };
    if (state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }
    var request = {
      method: options.method || "GET",
      headers: headers,
      cache: "no-store"
    };
    if (options.body) {
      request.body = JSON.stringify(options.body);
    }

    return fetch(BASE_URL + path, request).then(function (response) {
      return response.text().then(function (text) {
        var data = {};
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (err) {
            data = {};
          }
        }
        if (response.status === 401 && state.session && state.session.token) {
          handleUnauthorized();
          throw ApiError("로그인이 만료됐어요. 다시 들어와 주세요.", 401);
        }
        if (!response.ok) {
          var message = detailText(data ? data.detail : "");
          if (!message) {
            message = "요청을 처리하지 못했어요 (" + response.status + ")";
          }
          throw ApiError(message, response.status, response.headers.get("Retry-After"));
        }
        return data;
      });
    });
  }

  function errorText(err) {
    if (!err) {
      return "문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.";
    }
    if (err.status === 429) {
      var wait = err.retryAfter ? err.retryAfter + "초" : "잠시";
      return "요청이 너무 잦아요. " + wait + " 뒤에 다시 시도해 주세요.";
    }
    if (err.status === 401) {
      return "로그인하지 못했어요. 다시 시도해 주세요.";
    }
    if (err.status === 403) {
      return "이 계정으로는 들어올 수 없어요. ALLOWED_EMAILS 설정을 확인해 주세요.";
    }
    if (err.status === 422) {
      return "입력한 내용을 다시 확인해 주세요.";
    }
    if (err.message && err.message !== "Failed to fetch" && err.status) {
      return err.message;
    }
    return "연결하지 못했어요. 네트워크와 Render 주소를 확인해 주세요.";
  }

  /* -------------------------------------------------------------- 화면 */

  function showOnly(screen) {
    $("login-screen").hidden = screen !== "login";
    $("app-screen").hidden = screen !== "app";
  }

  function showLogin(message) {
    showOnly("login");
    var box = $("login-error");
    if (message) {
      box.textContent = message;
      box.hidden = false;
    } else {
      box.hidden = true;
    }
  }

  function showApp() {
    showOnly("app");
    $("user-email").textContent = state.session ? state.session.email : "";
  }

  function handleUnauthorized() {
    if (state.unauthorizedHandled) {
      return;
    }
    state.unauthorizedHandled = true;
    clearSession();
    state.session = null;
    stopPollers();
    showLogin("로그인이 만료됐어요. 다시 로그인해 주세요.");
  }

  function showError(area, message) {
    var box = $(area + "-error");
    if (!box) {
      return;
    }
    box.textContent = message;
    box.hidden = false;
  }

  function hideError(area) {
    var box = $(area + "-error");
    if (box) {
      box.hidden = true;
    }
  }

  /* ------------------------------------------------------------- 로그인 */

  function isPlaceholder(value) {
    if (!value) {
      return true;
    }
    return value.indexOf("YOUR_") >= 0 || value.indexOf("your-") >= 0 || value.indexOf("example.com") >= 0;
  }

  function configReady() {
    return !isPlaceholder(BASE_URL) && !isPlaceholder(CLIENT_ID);
  }

  function showConfigNote() {
    var note = $("login-note");
    note.textContent =
      "config.js에 Google 클라이언트 ID와 Render 주소를 먼저 넣어 주세요. " +
      "값을 채우면 Google 로그인 버튼이 나타납니다.";
    note.hidden = false;
    $("gsi-button").hidden = true;
  }

  function initGoogleSignIn() {
    if (!configReady()) {
      showConfigNote();
      return;
    }
    var attempts = 0;

    function waitForGoogle() {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        setupGoogleButton();
        return;
      }
      attempts += 1;
      if (attempts > 60) {
        showLogin("Google 로그인 스크립트를 불러오지 못했어요. 새로고침해 주세요.");
        return;
      }
      window.setTimeout(waitForGoogle, 250);
    }

    waitForGoogle();
  }

  function setupGoogleButton() {
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: onGoogleCredential,
      auto_select: false,
      cancel_on_tap_outside: true
    });
    window.google.accounts.id.renderButton($("gsi-button"), {
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "pill",
      logo_alignment: "left",
      width: 280,
      locale: "ko"
    });
  }

  function onGoogleCredential(response) {
    if (!response || !response.credential) {
      return;
    }
    hideError("login");
    $("gsi-button").style.opacity = "0.5";
    api("/api/auth/google", {
      method: "POST",
      body: { credential: response.credential }
    })
      .then(function (data) {
        state.unauthorizedHandled = false;
        saveSession({
          token: data.token,
          email: data.email,
          name: data.name || "",
          expiresAt: data.expires_at || ""
        });
        state.session = readSession();
        enterApp();
      })
      .catch(function (err) {
        showLogin(errorText(err));
      })
      .then(function () {
        $("gsi-button").style.opacity = "1";
      });
  }

  function logout() {
    clearSession();
    state.session = null;
    state.items = [];
    stopPollers();
    renderDesk();
    renderRoom();
    showLogin();
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* ignore */
      }
    }
  }

  /* -------------------------------------------------------------- 상태 */

  function restorePreferences() {
    var target = readRaw(STORAGE.target);
    state.deskTarget = target === "muse" ? "muse" : "pickle";
    var inputs = document.querySelectorAll('input[name="desk-target"]');
    for (var i = 0; i < inputs.length; i += 1) {
      inputs[i].checked = inputs[i].value === state.deskTarget;
    }

    var mode = readRaw(STORAGE.roomMode);
    state.roomMode = mode === "meeting" ? "meeting" : "single";

    var turns = Number(readRaw(STORAGE.meetingTurns));
    state.meetingTurns = MEETING_TURNS.indexOf(turns) >= 0 ? turns : 4;

    state.cleared = {};
    var cleared = readJson(STORAGE.cleared, []);
    if (Array.isArray(cleared)) {
      cleared.forEach(function (id) {
        state.cleared[id] = true;
      });
    }

    applyMode();
    applyTurns();
  }

  function applyMode() {
    var single = $("mode-single");
    var meeting = $("mode-meeting");
    single.classList.toggle("is-active", state.roomMode === "single");
    meeting.classList.toggle("is-active", state.roomMode === "meeting");
    single.setAttribute("aria-pressed", String(state.roomMode === "single"));
    meeting.setAttribute("aria-pressed", String(state.roomMode === "meeting"));
    $("turn-pills").hidden = state.roomMode !== "meeting";
    updateComposerCopy();
    writeRaw(STORAGE.roomMode, state.roomMode);
    scrollRoomSoon();
  }

  function applyTurns() {
    var pills = document.querySelectorAll(".turn-pill");
    for (var i = 0; i < pills.length; i += 1) {
      var value = Number(pills[i].getAttribute("data-turns"));
      pills[i].setAttribute("aria-pressed", String(value === state.meetingTurns));
    }
    writeRaw(STORAGE.meetingTurns, String(state.meetingTurns));
    updateComposerCopy();
    scrollRoomSoon();
  }

  function scrollRoomSoon() {
    window.setTimeout(function () {
      var log = $("chat-log");
      if (log && !log.hidden) {
        log.scrollTop = log.scrollHeight;
      }
    }, 0);
  }

  function updateComposerCopy() {
    var hint = $("composer-hint");
    var input = $("room-input");
    if (state.roomMode === "meeting") {
      var turns = state.meetingTurns;
      hint.textContent =
        "자동 회의 " + turns + "턴 · 메타 뮤즈와 피클AI가 번갈아 답해요 · 약 " + turns * 2 + "분";
      input.placeholder = turns + "턴 회의 주제를 적어 주세요";
    } else {
      hint.textContent = "한 번 묻고 한 번 답해요 · 보통 5분 안에 답이 와요";
      input.placeholder = "피클AI·메타 뮤즈에게 한 번 물어보기";
    }
  }

  /* -------------------------------------------------------------- 동기화 */

  function startPollers() {
    stopPollers();
    state.deskTimer = window.setInterval(function () {
      refresh({ quiet: true });
    }, POLL_DESK_MS);
    state.roomTimer = window.setInterval(function () {
      refresh({ quiet: true });
    }, POLL_ROOM_MS);
  }

  function stopPollers() {
    if (state.deskTimer) {
      window.clearInterval(state.deskTimer);
      state.deskTimer = null;
    }
    if (state.roomTimer) {
      window.clearInterval(state.roomTimer);
      state.roomTimer = null;
    }
    state.syncing = null;
  }

  function refresh(options) {
    options = options || {};
    if (!state.session) {
      return Promise.resolve();
    }
    if (state.syncing) {
      return state.syncing;
    }
    state.syncing = api("/api/agent-chat/feed")
      .then(function (data) {
        state.items = (data && data.items) || [];
        renderDesk();
        renderRoom();
        markSynced();
        ackVisible();
      })
      .catch(function (err) {
        if (!options.quiet && err.status !== 401) {
          showError(state.tab === "desk" ? "desk" : "room", errorText(err));
        }
      })
      .then(function () {
        state.syncing = null;
      });
    return state.syncing;
  }

  function markSynced() {
    var stamp = formatTime(new Date().toISOString());
    $("desk-sync").textContent = "방금 확인 · " + stamp;
    $("room-sync").textContent = "방금 동기화 · " + stamp;
  }

  function ackVisible() {
    var ids = [];
    var seen = [];
    state.items.forEach(function (item) {
      var fingerprint = item.id + "@" + (item.replied_at || item.created_at);
      if (!item.acked && !state.acked[fingerprint] && isVisible(item)) {
        state.acked[fingerprint] = true;
        seen.push(fingerprint);
        ids.push(item.id);
      }
    });
    if (!ids.length) {
      return;
    }
    api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } }).catch(function () {
      seen.forEach(function (fingerprint) {
        delete state.acked[fingerprint];
      });
    });
  }

  function isVisible(item) {
    return !state.cleared[item.id];
  }

  /* -------------------------------------------------------- 비서실 지시 */

  function deskItems() {
    return state.items
      .filter(function (item) {
        return !item.meeting_id;
      })
      .sort(function (a, b) {
        return String(b.created_at).localeCompare(String(a.created_at));
      })
      .slice(0, DESK_LIMIT);
  }

  function renderDesk() {
    var list = $("desk-list");
    var items = deskItems();
    list.textContent = "";
    items.forEach(function (item) {
      list.appendChild(deskNode(item));
    });
    $("desk-empty").hidden = items.length > 0;
  }

  function deskNode(item) {
    var row = el("li", "instruction");
    var top = el("div", "instruction-top");

    var target = el(
      "span",
      "target-chip " + (item.source === "pickle" ? "pickle" : "muse"),
      item.source === "pickle" ? "피클AI" : "메타 뮤즈"
    );
    top.appendChild(target);

    var done = item.status === "done" && item.reply;
    top.appendChild(el("span", "state-chip" + (done ? " done" : ""), done ? "답변 도착" : "답변 대기"));
    top.appendChild(el("span", "instruction-time", formatTime(item.created_at)));
    row.appendChild(top);

    row.appendChild(el("p", "instruction-question", stripHeader(item.message)));

    if (done) {
      row.appendChild(el("p", "instruction-answer", item.reply));
    } else {
      row.appendChild(el("p", "instruction-answer is-waiting", "답변을 기다리는 중…"));
    }
    return row;
  }

  function sendDesk(event) {
    event.preventDefault();
    var input = $("desk-input");
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    var button = $("desk-send");
    button.disabled = true;
    hideError("desk");
    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, meeting_turns: 1, target: state.deskTarget }
    })
      .then(function () {
        input.value = "";
        return refresh();
      })
      .catch(function (err) {
        showError("desk", errorText(err));
      })
      .then(function () {
        button.disabled = false;
      });
  }

  /* ---------------------------------------------------- 에이전트 채팅방 */

  function authorOf(source) {
    return AUTHORS[source] || AUTHORS.web;
  }

  function stripHeader(text) {
    var value = String(text || "");
    value = value.replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, "");
    value = value.replace(/^주제\s*:\s*/, "");
    return value.trim();
  }

  function formatTime(iso) {
    if (!iso) {
      return "";
    }
    var date = new Date(iso);
    if (isNaN(date.getTime())) {
      return "";
    }
    try {
      return date.toLocaleTimeString("ko-KR", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: "Asia/Seoul"
      });
    } catch (err) {
      return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    }
  }

  function renderRoom() {
    var log = $("chat-log");
    var empty = $("room-empty");
    var visible = state.items.filter(isVisible);
    var atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;

    log.textContent = "";
    visible.forEach(function (item) {
      appendItem(log, item);
    });

    if (!visible.length) {
      empty.textContent = state.items.length
        ? "대화를 화면에서 정리했어요.\n서버 기록은 그대로예요. 되돌리기로 다시 볼 수 있어요."
        : "아직 대화가 없어요.\n아래에서 첫 메시지를 보내면\n메타 뮤즈와 피클AI가 답해요.";
      empty.hidden = false;
      log.hidden = true;
    } else {
      empty.hidden = true;
      log.hidden = false;
      if (atBottom) {
        log.scrollTop = log.scrollHeight;
      }
    }
    updateStatusLine();
  }

  function appendItem(log, item) {
    var meeting = !!item.meeting_id;
    var turn = meeting && item.turn_index ? item.turn_index + "/" + item.max_turns : "";

    if (meeting && item.turn_index && item.turn_index > 1) {
      log.appendChild(relayBadge(item));
    } else {
      log.appendChild(myBubble(item.topic || stripHeader(item.message), item.created_at, turn));
    }

    if (item.status === "done" && item.reply) {
      log.appendChild(aiBubble(item));
    }
  }

  function avatar(cls, text) {
    return el("div", "avatar " + cls, text);
  }

  function myBubble(text, iso, turnChip) {
    var row = el("div", "msg me");
    row.appendChild(avatar("me", "나"));

    var column = el("div", "msg-column");
    column.appendChild(el("div", "msg-name", "나"));
    column.appendChild(el("div", "bubble", text));

    var meta = el("div", "msg-meta");
    if (turnChip) {
      meta.appendChild(el("span", "turn-chip", "회의 " + turnChip));
    }
    meta.appendChild(el("span", null, formatTime(iso)));
    column.appendChild(meta);

    row.appendChild(column);
    return row;
  }

  function aiBubble(item) {
    var author = authorOf(item.source);
    var row = el("div", "msg " + author.cls);
    row.appendChild(avatar(author.cls, author.emoji));

    var column = el("div", "msg-column");
    column.appendChild(el("div", "msg-name", author.name));
    column.appendChild(el("div", "bubble", item.reply));

    var meta = el("div", "msg-meta");
    if (item.meeting_id && item.turn_index) {
      meta.appendChild(el("span", "turn-chip", "회의 " + item.turn_index + "/" + item.max_turns));
    }
    meta.appendChild(el("span", null, formatTime(item.replied_at || item.created_at)));
    column.appendChild(meta);

    row.appendChild(column);
    return row;
  }

  function relayBadge(item) {
    var author = authorOf(item.source);
    var status = item.status === "done" ? "전달됨" : "전달 중";
    var badge = el(
      "div",
      "relay-badge" + (item.status === "done" ? " is-done" : ""),
      "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + author.name + "에게 " + status
    );
    return badge;
  }

  function updateStatusLine() {
    var line = $("chat-status");
    var pending = state.items.filter(function (item) {
      return item.status === "pending";
    });
    if (pending.length) {
      var latest = pending[pending.length - 1];
      var author = authorOf(latest.source);
      var text = "다음 답변을 기다려요 · " + author.name;
      if (latest.meeting_id && latest.turn_index) {
        text += " · 회의 " + latest.turn_index + "/" + latest.max_turns;
      }
      line.textContent = text;
      line.classList.add("is-waiting");
    } else {
      line.textContent = "동기화됨 · " + formatTime(new Date().toISOString());
      line.classList.remove("is-waiting");
    }
  }

  function sendRoom(event) {
    event.preventDefault();
    var input = $("room-input");
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    var turns = state.roomMode === "meeting" ? state.meetingTurns : 1;
    var button = $("room-send");
    button.disabled = true;
    hideError("room");

    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: text, meeting_turns: turns, target: "muse" }
    })
      .then(function () {
        input.value = "";
        autoGrow();
        return refresh();
      })
      .catch(function (err) {
        showError("room", errorText(err));
      })
      .then(function () {
        button.disabled = false;
      });
  }

  function autoGrow() {
    var input = $("room-input");
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 120) + "px";
  }

  function clearRoom() {
    if (!state.items.length) {
      return;
    }
    var ids = [];
    state.items.forEach(function (item) {
      state.cleared[item.id] = true;
      ids.push(item.id);
    });
    writeJson(STORAGE.cleared, ids);
    $("room-undo").hidden = false;
    renderRoom();
  }

  function undoClear() {
    state.cleared = {};
    removeKey(STORAGE.cleared);
    $("room-undo").hidden = true;
    renderRoom();
    var log = $("chat-log");
    log.scrollTop = log.scrollHeight;
  }

  /* ----------------------------------------------------------------- 탭 */

  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "desk";
    var isDesk = state.tab === "desk";
    $("tab-desk").hidden = !isDesk;
    $("tab-room").hidden = isDesk;
    $("tab-button-desk").classList.toggle("is-active", isDesk);
    $("tab-button-room").classList.toggle("is-active", !isDesk);
    $("tab-button-desk").setAttribute("aria-selected", String(isDesk));
    $("tab-button-room").setAttribute("aria-selected", String(!isDesk));
    if (!isDesk) {
      renderRoom();
      var log = $("chat-log");
      log.scrollTop = log.scrollHeight;
    }
  }

  /* --------------------------------------------------------------- 시작 */

  function enterApp() {
    state.unauthorizedHandled = false;
    showApp();
    restorePreferences();
    setTab("desk");
    refresh();
    startPollers();
  }

  function bindEvents() {
    $("logout-button").addEventListener("click", logout);

    $("tab-button-desk").addEventListener("click", function () {
      setTab("desk");
    });
    $("tab-button-room").addEventListener("click", function () {
      setTab("room");
    });

    var targets = document.querySelectorAll('input[name="desk-target"]');
    for (var i = 0; i < targets.length; i += 1) {
      targets[i].addEventListener("change", function (event) {
        state.deskTarget = event.target.value === "muse" ? "muse" : "pickle";
        writeRaw(STORAGE.target, state.deskTarget);
        $("desk-input").placeholder =
          state.deskTarget === "pickle"
            ? "피클AI에게 지시할 내용을 적어 주세요"
            : "메타 뮤즈에게 지시할 내용을 적어 주세요";
      });
    }

    $("desk-form").addEventListener("submit", sendDesk);
    $("room-form").addEventListener("submit", sendRoom);

    $("mode-single").addEventListener("click", function () {
      state.roomMode = "single";
      applyMode();
    });
    $("mode-meeting").addEventListener("click", function () {
      state.roomMode = "meeting";
      applyMode();
    });

    var pills = document.querySelectorAll(".turn-pill");
    for (var j = 0; j < pills.length; j += 1) {
      pills[j].addEventListener("click", function (event) {
        var value = Number(event.currentTarget.getAttribute("data-turns"));
        if (MEETING_TURNS.indexOf(value) >= 0) {
          state.meetingTurns = value;
          applyTurns();
        }
      });
    }

    $("room-clear").addEventListener("click", clearRoom);
    $("room-undo").addEventListener("click", undoClear);

    $("room-input").addEventListener("input", autoGrow);
    $("room-input").addEventListener("keydown", function (event) {
      if (event.key !== "Enter" || event.shiftKey) {
        return;
      }
      if (window.matchMedia && window.matchMedia("(min-width: 720px)").matches) {
        event.preventDefault();
        $("room-form").dispatchEvent(new Event("submit", { cancelable: true }));
      }
    });

    $("desk-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        $("desk-form").dispatchEvent(new Event("submit", { cancelable: true }));
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.session) {
        refresh({ quiet: true });
      }
    });
  }

  function boot() {
    bindEvents();
    restorePreferences();

    if (!configReady()) {
      showConfigNote();
      showOnly("login");
      return;
    }
    initGoogleSignIn();

    var session = readSession();
    if (!session) {
      showLogin();
      return;
    }
    state.session = session;
    showApp();
    setTab("desk");
    api("/api/auth/me")
      .then(function () {
        enterApp();
      })
      .catch(function (err) {
        if (err.status === 401) {
          return;
        }
        enterApp();
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
