// =============================================================
//  app.js  画面遷移・状態管理・演出
// =============================================================
import { CONFIG } from "../config.js";
import * as store from "./storage.js";
import { sfx, unlockAudio, getCtx, playKobito, stopKobito } from "./audio.js";
import { startCamera, stopCamera } from "./camera.js";
import { initAdmin } from "./admin.js";

const $ = (s, el = document) => el.querySelector(s);
const stageEl = $("#stage");
const overlayEl = $("#overlay");
const fxLayer = $("#fx-layer");

const KID_COLORS = ["red", "green", "gold", "blue", "pink"];

// ---------- 状態 ----------
const state = {
  stage: clampStage(store.load("stage", 0)),
  misses: store.load("misses", 0),
  started: false
};
let current = { cleanup: null, skip: null, cornerTap: null };

function clampStage(n) { n = Number(n) || 0; return Math.max(0, Math.min(6, n)); }

// ---------- 小さな道具 ----------
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const nl2br = s => esc(s).replace(/\n/g, "<br>");
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function getNames() {
  const saved = store.load("names", []);
  return CONFIG.key1.hints.map((h, i) => (saved[i] && saved[i].trim()) || h.defaultName);
}

function keysUnlocked(stage) { return stage >= 5 ? 3 : stage >= 4 ? 2 : stage >= 3 ? 1 : 0; }

function updateHud(count = keysUnlocked(state.stage)) {
  const keys = $("#keys");
  keys.classList.toggle("hidden", state.stage === 0);
  keys.querySelectorAll(".keyslot").forEach((el, i) => {
    const open = i < count;
    if (open && !el.classList.contains("open")) {
      el.classList.add("open", "just");
      setTimeout(() => el.classList.remove("just"), 900);
    }
    if (!open) el.classList.remove("open");
    el.textContent = open ? "🔑" : "🔒";
  });
}

function shake(el, cls = "shake") {
  el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 700);
}

function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* noop */ } }

// ---------- 画面遷移 ----------
function goTo(n) {
  if (current.cleanup) { try { current.cleanup(); } catch (e) { console.warn(e); } }
  if (activeScene) { try { activeScene.destroy(); } catch (e) {} activeScene = null; }
  stopKobito();
  current = { cleanup: null, skip: null, cornerTap: null };
  overlayEl.innerHTML = "";
  overlayEl.className = "";
  state.stage = clampStage(n);
  store.save("stage", state.stage);
  updateHud();
  stageEl.innerHTML = "";
  stageEl.scrollTop = 0;
  const screen = SCREENS[state.stage];
  let res = {};
  try {
    res = screen(stageEl) || {};
  } catch (e) {
    // 古い ファイルが まざった ときなど：まっしろに しないで よみこみなおしボタンを だす
    console.error(e);
    document.body.classList.remove("in-call");
    stageEl.innerHTML = `
      <section class="screen">
        <div class="resume-card">
          <div class="resume-emoji">${santaImg("komari", "resume-santa")}</div>
          <div>あれれ？ がめんが うまく ひらけなかったよ</div>
          <button class="btn btn-green btn-xl" id="reloadBtn">もういちど よみこむ</button>
          <div class="papa-note">（パパへ）${esc(e && e.message)}</div>
        </div>
      </section>`;
    $("#reloadBtn", stageEl).addEventListener("click", () => location.reload());
  }
  current.cleanup = res.cleanup || null;
  current.skip = res.skip || null;
  current.cornerTap = res.cornerTap || null;
}

function skipCurrent() {
  // クロサンタの せりふちゅうなら、まず せりふを とばす
  if (activeScene) { activeScene.skip(); return; }
  if (current.skip) current.skip();
}

// カギがあく演出 → つぎの画面へ
function showUnlock(n, next) {
  overlayEl.className = "show";
  overlayEl.innerHTML = `
    <div class="unlock-card">
      <div class="unlock-lock">🔒</div>
      <div class="unlock-side">
        <div class="unlock-text hidden">${n}つめの カギが<br><b>あいた！</b></div>
        <div class="unlock-count hidden">カギ ${n} / 3</div>
        <button class="btn btn-gold hidden" id="unlockNext">${n < 3 ? "つぎへ すすむ！" : "🎉 おいわいへ！"}</button>
      </div>
    </div>`;
  const lock = $(".unlock-lock", overlayEl);
  sfx.pop();
  lock.classList.add("wiggle");
  setTimeout(() => {
    lock.classList.remove("wiggle");
    lock.textContent = "🔓";
    lock.classList.add("burst");
    sfx.unlock();
    vibrate([60, 40, 120]);
    confetti.burst(window.innerWidth / 2, window.innerHeight * 0.35, 90);
    $(".unlock-text", overlayEl).classList.remove("hidden");
    $(".unlock-count", overlayEl).classList.remove("hidden");
    updateHud(n);
  }, 900);
  setTimeout(() => {
    const b = $("#unlockNext", overlayEl);
    if (!b) return;
    b.classList.remove("hidden");
    b.onclick = () => { sfx.pop(); goTo(next); };
  }, 2000);
}

// =============================================================
//  クロサンタ（わるもの）の えんしゅつ
//  kuroScene(host, lines) … せりふを じゅんばんに だす。さいごに ボタン → resolve
// =============================================================
const KURO_IMG = { normal: "./assets/kuro-normal.png", giku: "./assets/kuro-giku.png", naki: "./assets/kuro-naki.png" };
const SANTA_IMG = { smile: "./assets/santa-smile.png", komari: "./assets/santa-komari.png" };
function santaImg(face = "smile", cls = "santa-img") { return `<img class="${cls}" src="${SANTA_IMG[face] || SANTA_IMG.smile}" alt="サンタ" draggable="false">`; }
const fillVars = (t, vars = {}) => String(t ?? "").replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
let activeScene = null;

function kuroFaceSound(face) {
  if (face === "giku") sfx.giku();
  else if (face === "naki") sfx.sob();
  else sfx.guhuhu();
}

function kuroScene(host, lines, { vars = {}, doneLabel = "つぎへ すすむ！", entrance = "glitch" } = {}) {
  return new Promise(resolve => {
    const wrap = document.createElement("div");
    wrap.className = "kuro-scene";
    wrap.innerHTML = `
      <div class="ks-flash"></div>
      <div class="ks-left">
        <div class="ks-char mood-normal" id="ksChar"><img id="ksImg" alt="クロサンタ" draggable="false">
          <div class="ks-tears"><i></i><i></i><i></i><i></i></div>
        </div>
      </div>
      <div class="ks-right">
        <div class="ks-name" id="ksName"></div>
        <div class="ks-row">
          <div class="ks-bubble" id="ksBubble"></div>
          <div class="ks-photo hidden" id="ksPhoto"><img alt="" draggable="false"></div>
        </div>
        <div class="ks-foot">
          <span class="ks-tap" id="ksTap">タッチで つぎへ ▶</span>
          <button class="btn btn-gold btn-pulse hidden" id="ksDone">${esc(doneLabel)}</button>
        </div>
      </div>`;
    host.appendChild(wrap);
    // がぞうを さきに よみこむ（きりかえで ちらつかない ように）
    [...Object.values(KURO_IMG), ...Object.values(SANTA_IMG)].forEach(src => { const i = new Image(); i.src = src; });

    const charEl = $("#ksChar", wrap), img = $("#ksImg", wrap), bubble = $("#ksBubble", wrap);
    let idx = -1, typing = null, full = "", typed = false, finished = false;

    const finish = () => {
      if (finished) return; finished = true;
      clearInterval(typing);
      wrap.classList.add("ks-out");
      setTimeout(() => wrap.remove(), 350);
      if (activeScene && activeScene.wrap === wrap) activeScene = null;
      resolve();
    };

    const typeAll = () => {
      clearInterval(typing); typed = true;
      bubble.innerHTML = nl2br(full);
      if (idx === lines.length - 1) {
        $("#ksTap", wrap).classList.add("hidden");
        $("#ksDone", wrap).classList.remove("hidden");
      }
    };

    const show = i => {
      idx = i;
      const L = typeof lines[i] === "string" ? { text: lines[i] } : lines[i];
      const isSanta = L.who === "santa";
      full = fillVars(L.text, vars);
      $("#ksName", wrap).textContent = isSanta ? "サンタ" : "クロサンタ";
      $("#ksName", wrap).className = `ks-name ${isSanta ? "n-santa" : "n-kuro"}`;
      bubble.className = `ks-bubble ${isSanta ? "b-santa" : "b-kuro"}`;
      if (isSanta) {
        const face = SANTA_IMG[L.face] ? L.face : "smile";
        img.src = SANTA_IMG[face];
        charEl.className = `ks-char mood-santa-${face}`;
        void charEl.offsetWidth; charEl.classList.add("pop");
        sfx.pikon();
      } else {
        const face = KURO_IMG[L.face] ? L.face : "normal";
        img.src = KURO_IMG[face];
        charEl.className = `ks-char mood-${face}`;
        void charEl.offsetWidth; charEl.classList.add("pop");
        kuroFaceSound(face);
        if (face === "giku") vibrate([60, 40, 60]);
      }
      const ph = $("#ksPhoto", wrap);
      if (L.image) {
        const pimg = ph.querySelector("img");
        if (ph.classList.contains("hidden") || pimg.getAttribute("src") !== L.image) {
          pimg.src = L.image;
          ph.classList.remove("hidden", "pop"); void ph.offsetWidth; ph.classList.add("pop");
          setTimeout(() => sfx.pikon(), 250);
        }
      } else ph.classList.add("hidden");
      wrap.classList.toggle("with-photo", !!L.image);
      typed = false;
      let n = 0;
      bubble.innerHTML = "";
      clearInterval(typing);
      typing = setInterval(() => {
        n++;
        bubble.innerHTML = nl2br(full.slice(0, n));
        if (n % 3 === 0 && !/\s/.test(full[n - 1] || "")) sfx.key(isSanta ? 5 + (n % 4) : n % 3);
        if (n >= full.length) typeAll();
      }, 55);
    };

    wrap.addEventListener("click", e => {
      if (finished) return;
      if (e.target.closest("#ksDone")) { sfx.pop(); finish(); return; }
      if (!typed) { typeAll(); return; }
      if (idx < lines.length - 1) { sfx.pop(); show(idx + 1); }
    });

    activeScene = { wrap, skip: finish, destroy: () => { clearInterval(typing); } };
    if (entrance === "glitch") {
      wrap.classList.add("ks-glitch");
      sfx.glitch(); vibrate([30, 30, 30]);
      setTimeout(() => wrap.classList.remove("ks-glitch"), 700);
      setTimeout(() => !finished && show(0), 650);
    } else {
      setTimeout(() => !finished && show(0), 250);
    }
  });
}

// ちいさな クロサンタが はしっこに ぴょこっと でて ひとこと
function kuroPop(host, face, text) {
  const d = document.createElement("div");
  d.className = `kuro-pop mood-${face}`;
  d.innerHTML = `<img src="${KURO_IMG[face] || KURO_IMG.giku}" alt=""><div class="kp-bubble">${nl2br(text)}</div>`;
  host.appendChild(d);
  kuroFaceSound(face);
  setTimeout(() => d.classList.add("kp-out"), 2300);
  setTimeout(() => d.remove(), 2800);
}

// =============================================================
//  みえない こびと：ちいさな ふきだし ＋ パパの ろくおん（たかい こえ）
// =============================================================
async function kobitoSay(key, bubbleEl) {
  const text = (CONFIG.key2.kobito || {})[key] || "";
  if (bubbleEl) {
    bubbleEl.innerHTML = nl2br(text);
    bubbleEl.classList.remove("kb-show"); void bubbleEl.offsetWidth; bubbleEl.classList.add("kb-show");
  }
  const blob = await store.getBlob(`kobito-${key}`);
  if (blob) {
    await Promise.race([playKobito(blob), sleep(12000)]);
  } else {
    // ろくおんが ないときは ピピピ と しゃべる
    const n = Math.min(14, Math.max(5, Math.round(text.length / 3)));
    sfx.chirp(n);
    await sleep(Math.max(1600, text.length * 90));
  }
}

// =============================================================
//  画面0  スタート待機
// =============================================================
function screen0(el) {
  el.innerHTML = `
    <section class="screen s0 land">
      <div class="col col-l">
        <div class="s0-title">
          <div class="s0-sub">サンタからの</div>
          <div class="s0-main">きんきゅう<br>ミッション</div>
        </div>
        <div class="s0-deco">🎁 ⭐ 🎁</div>
      </div>
      <div class="col col-r">
        <button class="touch-me" id="touchMe">
          <span class="touch-emoji">📩</span>
          <span class="touch-label">スマホを<br>タッチしてね！</span>
        </button>
      </div>
    </section>`;
  const btn = $("#touchMe", el);
  let done = false;
  btn.addEventListener("click", async () => {
    if (done) return; done = true;
    await startSession();
    goTo(1);
  });
  return { skip: () => btn.click() };
}

async function startSession() {
  state.started = true;
  await unlockAudio();
  requestWakeLock();
  // よこむきに こてい（ホーム画面から ひらいた ときは manifest で こてい される）
  try { await screen.orientation?.lock?.("landscape"); } catch (e) { /* noop */ }
}

// =============================================================
//  画面1  きんきゅうメール着信 ＆ オープニング
// =============================================================
function screen1(el) {
  el.innerHTML = `
    <section class="screen s1">
      <div class="ringing" id="ringing">
        <div class="phone-ring">📱</div>
        <div class="ring-waves"><span></span><span></span><span></span></div>
        <div class="popup pop-in">
          <div class="popup-icon">✉️</div>
          <div class="popup-title">${nl2br(CONFIG.opening.title)}</div>
          <button class="btn btn-red btn-pulse" id="openMail">メールを ひらく</button>
        </div>
      </div>
      <div class="letter hidden" id="letter">
        <div class="letter-santa" id="letterSanta">${santaImg("smile")}</div>
        <div class="letter-side">
          <div class="letter-paper">
            <div class="letter-from">サンタより</div>
            <div class="letter-body" id="letterBody"></div>
          </div>
          <div class="letter-foot">
            <div class="tap-note" id="tapNote">タッチすると はやく よめるよ</div>
            <div class="letter-locks hidden" id="letterLocks"><span>🔒</span><span>🔒</span><span>🔒</span></div>
            <button class="btn btn-green btn-pulse hidden" id="startMission">ミッション スタート！</button>
          </div>
        </div>
      </div>
    </section>`;

  // 着信演出（ひらくまで くりかえす）
  let ringCount = 0;
  const ring = () => {
    sfx.ring();
    vibrate([200, 100, 200]);
    shake(document.body, "screen-shake");
    if (++ringCount > 12) clearInterval(ringTimer);
  };
  ring();
  const ringTimer = setInterval(ring, 1800);

  let typingTimer = null, kuroTimer = null, alive = true;
  let typedAll = false, worried = false;
  const setWorried = () => {
    worried = true;
    const ls = $("#letterSanta", el);
    ls.innerHTML = santaImg("komari");
    ls.classList.add("worried");
    sfx.wrong();
  };
  const finishTyping = () => {
    if (typedAll) return;
    typedAll = true;
    clearInterval(typingTimer);
    $("#letterBody", el).innerHTML = nl2br(CONFIG.opening.message);
    if (!worried && CONFIG.opening.message.includes("たいへん")) setWorried();
    $("#tapNote", el).classList.add("hidden");
    $("#letterLocks", el).classList.remove("hidden");
    // そこへ クロサンタが わりこんでくる！
    kuroTimer = setTimeout(() => {
      kuroScene($(".s1", el), CONFIG.kuro.opening, { doneLabel: "ミッション スタート！" })
        .then(() => { if (alive) { sfx.correct(); goTo(2); } });
    }, 1600);
  };

  const openMail = () => {
    clearInterval(ringTimer);
    sfx.whoosh();
    $("#ringing", el).classList.add("hidden");
    $("#letter", el).classList.remove("hidden");
    // 1もじずつ でてくる
    const text = CONFIG.opening.message;
    const body = $("#letterBody", el);
    let i = 0;
    typingTimer = setInterval(() => {
      i++;
      body.innerHTML = nl2br(text.slice(0, i));
      if (!worried && text.slice(0, i).includes("たいへん")) setWorried();
      if (i % 3 === 0 && text[i - 1] !== " " && text[i - 1] !== "\n") {
        // ぴこぴこ しゃべる音
        sfx.key(Math.floor(Math.random() * 4));
      }
      if (i >= text.length) finishTyping();
    }, 75);
  };

  $("#openMail", el).addEventListener("click", openMail);
  $("#letter", el).addEventListener("click", e => { if (e.target.id !== "startMission") finishTyping(); });
  $("#startMission", el).addEventListener("click", () => { sfx.correct(); goTo(2); });

  return {
    cleanup: () => { alive = false; clearInterval(ringTimer); clearInterval(typingTimer); clearTimeout(kuroTimer); },
    skip: () => goTo(2)
  };
}

// =============================================================
//  画面2  カギ①  5けたの パスコード
// =============================================================
function screen2(el) {
  const names = getNames();
  const hints = CONFIG.key1.hints;
  // 1にん 1つの こたえ（2けたの 子も いる）。ぜんぶ つなげると せいかいの ばんごう
  const answers = hints.map(h => String(h.answer));
  const code = answers.join("");
  const TOTAL = code.length;
  const starts = answers.map((a, i) => answers.slice(0, i).join("").length);
  const ownerOf = pos => { let k = 0; for (let i = 0; i < answers.length; i++) if (pos >= starts[i]) k = i; return k; };
  const D = CONFIG.key1.date || {};
  el.innerHTML = `
    <section class="screen s2 land">
      <div class="col col-l">
      <div class="mission-head"><span class="mh-num">1</span><span>1つめの カギ</span></div>
      <p class="lead">ヒントの ばしょの <b>もんだい</b>を といて、こたえを いれてね！</p>
      <div class="hints">
        ${hints.map((h, i) => `
          <div class="hint c-${KID_COLORS[i]}">
            <span class="hint-no">${i + 1}</span>
            <span class="hint-text"><b class="hint-who">${esc(names[i])}</b>${esc(String(h.text).replace(/\n/g, " ")).replace(/\{name\}/g, `<b>${esc(names[i])}</b>`)}</span>
          </div>`).join("")}
      </div>
      </div>
      <div class="col col-r">
      <div class="code-boxes" id="boxes" style="grid-template-columns: ${answers.map(a => `minmax(0, ${a.length}fr)`).join(" ")}">
        ${hints.map((h, i) => `
          <div class="cbox c-${KID_COLORS[i]} ${answers[i].length > 1 ? "wide" : ""}" data-i="${i}">
            <div class="cname">${esc(names[i])}</div>
            <div class="cdigits">${answers[i].split("").map(() => `<span class="cdigit"></span>`).join("")}</div>
          </div>`).join("")}
      </div>
      <div class="turn-row"><div class="turn" id="turn"></div>
        <button class="eh-btn ${state.misses >= 3 ? "" : "hidden"}" id="ehBtn">💡 ヒント</button></div>
      <div class="keypad" id="keypad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(n => `<button class="kp kp-n" data-n="${n}">${n}</button>`).join("")}
        <button class="kp kp-del" data-act="del">けす</button>
        <button class="kp kp-ok" data-act="ok">けってい</button>
      </div>
      </div>
      <div class="toast hidden" id="toast"></div>

      <div class="eh-layer hidden" id="extraHint">
        <div class="extra-hint">
          <div class="eh-title">${santaImg("smile", "eh-santa")} サンタからの ついかヒント！</div>
          <div>${nl2br(CONFIG.key1.extraHintAfter3Misses)}</div>
          <button class="btn btn-gold" id="ehClose">わかった！</button>
        </div>
      </div>

      <div class="date-reveal hidden" id="dateReveal">
        <div class="dr-digits" id="drDigits">${code.split("").map(d => `<span>${esc(d)}</span>`).join("")}</div>
        <div class="dr-date hidden" id="drDate">
          <span class="dr-y">${esc(D.year || "")}<small>ねん</small></span>
          <span class="dr-m">${esc(D.month || "")}<small>がつ</small></span>
          <span class="dr-d">${esc(D.day || "")}<small>にち</small></span>
        </div>
        <div class="dr-msg hidden" id="drMsg">${nl2br(CONFIG.key1.dateMessage || "")}</div>
        <button class="btn btn-gold btn-xl btn-pulse hidden" id="drGo">🔑 カギを あける！</button>
      </div>
    </section>`;

  const entered = [];
  let locked = false;
  let scrolledToPad = false;
  const boxes = [...el.querySelectorAll(".cbox")];
  const turnEl = $("#turn", el);
  const okBtn = el.querySelector('[data-act="ok"]');

  const refresh = () => {
    const cur = entered.length < TOTAL ? ownerOf(entered.length) : -1;
    boxes.forEach((b, i) => {
      const cells = [...b.querySelectorAll(".cdigit")];
      cells.forEach((c, j) => { c.textContent = entered[starts[i] + j] ?? ""; });
      b.classList.toggle("filled", entered.length >= starts[i] + answers[i].length);
      b.classList.toggle("active", i === cur);
    });
    if (cur >= 0) {
      const left = starts[cur] + answers[cur].length - entered.length;
      const two = answers[cur].length > 1;
      turnEl.innerHTML = `<span class="turn-name c-${KID_COLORS[cur]}">${esc(names[cur])}</span>の ばん！` +
        (two ? `<small class="turn-sub">（2けた：あと ${left}こ）</small>` : "");
    } else {
      turnEl.innerHTML = `そろったら「けってい」！`;
    }
    okBtn.classList.toggle("ready", entered.length === TOTAL);
  };

  const toast = (msg, cls) => {
    const t = $("#toast", el);
    t.className = `toast ${cls}`;
    t.innerHTML = msg;
    setTimeout(() => t.classList.add("hidden"), 1600);
  };

  // せいかい → すうじが ひづけに かわる → カギ
  let revealTimers = [];
  const success = () => {
    locked = true;
    sfx.correct();
    toast("ピンポーン！", "good");
    boxes.forEach((b, i) => setTimeout(() => b.classList.add("win"), i * 90));
    const R = $("#dateReveal", el);
    const at = (ms, fn) => revealTimers.push(setTimeout(fn, ms));
    at(1300, () => {
      R.classList.remove("hidden");
      [...$("#drDigits", el).children].forEach((d, i) => at(i * 160, () => { d.classList.add("in"); sfx.key(i + 2); }));
    });
    at(1300 + TOTAL * 160 + 700, () => {
      $("#drDigits", el).classList.add("split");   // 26 / 12 / 05 に わかれる
      sfx.pikon();
    });
    at(1300 + TOTAL * 160 + 1900, () => {
      $("#drDigits", el).classList.add("hidden");
      const dd = $("#drDate", el); dd.classList.remove("hidden"); dd.classList.add("pop-in");
      sfx.fanfare();
      confetti.burst(window.innerWidth / 2, window.innerHeight * 0.35, 90);
    });
    at(1300 + TOTAL * 160 + 3100, () => {
      const m = $("#drMsg", el); m.classList.remove("hidden"); m.classList.add("pop-in");
      sfx.twinkle();
    });
    at(1300 + TOTAL * 160 + 4100, () => $("#drGo", el).classList.remove("hidden"));
  };
  $("#drGo", el).addEventListener("click", () => { sfx.pop(); showUnlock(1, 3); });
  const openExtra = () => { const L = $("#extraHint", el); L.classList.remove("hidden"); L.firstElementChild.classList.remove("pop-in"); void L.offsetWidth; L.firstElementChild.classList.add("pop-in"); sfx.pikon(); };
  $("#ehBtn", el).addEventListener("click", openExtra);
  $("#ehClose", el).addEventListener("click", () => { sfx.pop(); $("#extraHint", el).classList.add("hidden"); });

  $("#keypad", el).addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b || locked) return;
    // さいしょに おしたら キーパッドが ぜんぶ みえるように スクロール
    if (!scrolledToPad) { scrolledToPad = true; $("#keypad", el).scrollIntoView({ behavior: "smooth", block: "end" }); }
    b.classList.remove("tapped"); void b.offsetWidth; b.classList.add("tapped");
    if (b.dataset.n !== undefined) {
      if (entered.length >= TOTAL) { sfx.erase(); shake($("#boxes", el)); return; }
      const n = Number(b.dataset.n);
      entered.push(n);
      sfx.key(n);
      const box = boxes[ownerOf(entered.length - 1)];
      box.classList.remove("popd"); void box.offsetWidth; box.classList.add("popd");
      refresh();
    } else if (b.dataset.act === "del") {
      if (entered.length) { entered.pop(); sfx.erase(); refresh(); }
    } else if (b.dataset.act === "ok") {
      if (entered.length < TOTAL) { sfx.erase(); shake(turnEl); return; }
      if (entered.join("") === code) {
        success();
      } else {
        state.misses++;
        store.save("misses", state.misses);
        sfx.wrong();
        vibrate([80, 60, 80]);
        shake($("#boxes", el));
        toast("ブブー！<br>もういちど たしかめてみよう！", "bad");
        locked = true;
        setTimeout(() => {
          entered.length = 0; locked = false; refresh();
          if (state.misses >= 3 && $("#ehBtn", el).classList.contains("hidden")) {
            $("#ehBtn", el).classList.remove("hidden");
            openExtra();
          }
        }, 1300);
      }
    }
  });

  refresh();
  return {
    cleanup: () => revealTimers.forEach(clearTimeout),
    skip: () => {
      if (locked) { showUnlock(1, 3); return; }
      entered.length = 0; code.split("").forEach(d => entered.push(Number(d))); refresh();
      success();
    }
  };
}

// =============================================================
//  画面3  カギ②  つみきパズル ＆ スキャン
// =============================================================
function silhouetteHTML(rows) {
  const cols = Math.max(...rows.map(r => r.length));
  return `<div class="sil-grid" style="--cols:${cols};--rows:${rows.length}">
    ${rows.map(r => r.padEnd(cols, "0").split("").map(c => `<div class="sil-cell ${c === "1" ? "on" : ""}"></div>`).join("")).join("")}
  </div>`;
}

function screen3(el) {
  const K = CONFIG.key2;
  const names = getNames();
  const boxPhoto = K.boxPhoto || "";
  const TEAMS = ["red", "blue"].map(id => ({ id, ...K.teams[id] }));
  const teamNames = t => t.members.map(i => esc(names[i] || "")).join("・");
  const prog = store.load("key2prog", {}) || {};   // { red, blue, bag } とちゅうから でも つづけられる
  const saveProg = () => store.save("key2prog", prog);

  el.innerHTML = `
    <section class="screen s3 land" id="s3">
      <!-- A：はこを さがす -->
      <div class="s3-phase" id="phBox">
        <div class="col col-l">
          <div class="mission-head"><span class="mh-num">2</span><span>2つめの カギ</span></div>
          <div class="big-title">こびとの つみき</div>
          <div class="hint-card box-card">
            ${boxPhoto ? `<button class="box-thumb" id="boxThumb"><img src="${esc(boxPhoto)}" alt="はこ"><span>🔍</span></button>` : `<span class="hc-icon">📦</span>`}
            <span>${nl2br(K.boxHint || "").replace("てがみ", "<b>てがみ</b>")}</span>
          </div>
          <button class="btn btn-green btn-xl btn-pulse" id="foundBox">はこを みつけた！</button>
        </div>
        <div class="col col-r">
          <div class="kobito-land" id="kLand">
            <img class="kl-bg" src="./assets/kobito-village.jpg" alt="こびとの くに" draggable="false">
            <i class="kl-lamp l1"></i><i class="kl-lamp l2"></i>
            <i class="kl-win w1"></i><i class="kl-win w2"></i><i class="kl-win w3"></i>
            <div class="kl-steps" id="kSteps"></div>
            <div class="kb-bubble" id="kLandBubble"></div>
            <button class="kl-glass" id="kGlass">🔍</button>
          </div>
          <div class="kl-caption">こびとは ちいさすぎて みえないよ。<br>でも、どこかに いるかも…？</div>
        </div>
      </div>

      <!-- B：2チームで 4ピース -->
      <div class="s3-phase hidden" id="phTeams">
        <div class="teams-head">てがみを みて、チームで かたちを つくろう！ <span class="warn-bag">⚠️ くろい ふくろは まだ あけないでね！</span></div>
        <div class="teams">
          ${TEAMS.map(t => `
            <div class="team team-${t.id}" id="team-${t.id}">
              <div class="team-name">${esc(t.label)}<small>${teamNames(t)}</small></div>
              <div class="team-shape">${silhouetteHTML(t.shape)}</div>
              <button class="btn team-btn" data-team="${t.id}">📷 できた！ スキャン</button>
              <div class="team-clear">クリア！</div>
            </div>`).join("")}
        </div>
      </div>

      <!-- C：くろい ふくろ → 8ピース -->
      <div class="s3-phase hidden" id="phFinal">
        <div class="col col-l final-col">
          <div class="final-shape">${silhouetteHTML(K.finalShape)}</div>
        </div>
        <div class="col col-r">
          <div class="mission-head"><span class="mh-num">2</span><span>さいごの もんだい</span></div>
          <div class="big-title">みんなで つくろう！</div>
          <div class="final-sub">8この ピースを ぜんぶ つかって<br>この かたちを つくってね</div>
          <div class="diff-timer"><div class="dt-fill" id="fFill"></div></div>
          <div class="kobito-mini" id="fHint"><div class="kb-bubble" id="fBubble"></div></div>
          <button class="btn btn-green btn-xl btn-pulse" id="done">かたちが できた！</button>
        </div>
      </div>

      <!-- くろい ふくろを あけて -->
      <div class="bag-layer hidden" id="bagLayer">
        <div class="carry-title">こびとたちから おしらせ</div>
        <div class="kl-steps" id="bSteps"></div>
        <div class="kb-bubble carry-bubble" id="bagBubble"></div>
        <button class="btn btn-gold btn-xl btn-pulse hidden" id="bagOpen">🖤 ふくろを あけた！</button>
      </div>

      <div class="scan hidden" id="scan">
        <video id="camVideo" playsinline muted></video>
        <div class="scan-fallback hidden" id="scanFallback">
          <div class="sf-santa">🧩</div><div class="sf-scope">🔍</div>
        </div>
        <div class="scan-top" id="scanTop">こびとたちに みせてね！</div>
        <div class="scan-frame"><i></i><i></i><i></i><i></i><div class="laser"></div></div>
        <div class="scan-bottom">
          <div class="scan-status" id="scanStatus">こびとが しらべてるよ…</div>
          <div class="scan-bar"><div class="scan-fill" id="scanFill"></div></div>
        </div>
        <div class="scan-kobito"><div class="kb-bubble" id="scanBubble"></div></div>
        <div class="scan-count hidden" id="scanCount"></div>
        <button class="scan-back" id="scanBack">もどる</button>
        <div class="scan-perfect hidden" id="scanPerfect">ピピッ！<br><b>ぴったり！</b></div>
      </div>

      <div class="box-zoom hidden" id="boxZoom"><img src="${esc(boxPhoto)}" alt=""><div class="bz-note">タッチで とじる</div></div>

      <div class="carry hidden" id="carry">
        <div class="carry-title">こびとたちが カギを はこんで くるよ…</div>
        <div class="kl-steps" id="cSteps"></div>
        <div class="carry-key" id="carryKey">🔑</div>
        <div class="kb-bubble carry-bubble" id="carryBubble"></div>
      </div>
    </section>`;

  const video = $("#camVideo", el);
  const scan = $("#scan", el);
  let timer = null, beepTimer = null, stepTimer = null, hintTimer = null, startAt = 0, finished = false, scanning = false, alive = true;
  let lastCount = -1, scanMode = null, phase = "intro", finalStart = 0, hinted = false;

  const showPhase = id => ["phBox", "phTeams", "phFinal"].forEach(p => $("#" + p, el).classList.toggle("hidden", p !== id));

  // ちいさな あしあとが テテテッと あるく（みえないけど いる！）
  const walk = (host, fromX, toX, y = 70) => {
    if (!host) return;
    const n = 7;
    for (let i = 0; i < n; i++) {
      setTimeout(() => {
        if (!alive) return;
        const f = document.createElement("span");
        f.className = "foot";
        const t = i / (n - 1);
        const x = fromX + (toX - fromX) * t, yy = (typeof y === "number" ? y : y[0] + (y[1] - y[0]) * t);
        const ang = Math.atan2((typeof y === "number" ? 0 : y[1] - y[0]) * 0.56, toX - fromX) * 180 / Math.PI + 90;
        f.style.left = `${x + (i % 2 ? 1.2 : -1.2)}%`; f.style.top = `${yy}%`;
        f.style.transform = `rotate(${ang}deg)`;
        host.appendChild(f);
        sfx.tiptoe();
        setTimeout(() => f.remove(), 1600);
      }, i * 170);
    }
  };
  const ambient = (host, steps) => {
    clearInterval(stepTimer);
    const go = () => {
      const r = Math.random();
      if (r < 0.4) walk(steps, 46 + Math.random() * 6, 52 + Math.random() * 6, [96, 72]);
      else if (r < 0.7) walk(steps, 60, 72, [78, 70]);
      else { const w = host?.querySelectorAll(".kl-win"); const k = w && w[Math.floor(Math.random() * w.length)]; if (k) { k.classList.remove("on"); void k.offsetWidth; k.classList.add("on"); sfx.tiptoe(); } }
    };
    go();
    stepTimer = setInterval(go, 2200);
  };

  const stopScan = () => {
    clearInterval(timer); clearInterval(beepTimer);
    stopCamera(video);
    scanning = false;
  };

  // ---- スキャン（チーム / さいご どちらも） ----
  const beginScan = async (mode, label) => {
    if (scanning) return;
    scanMode = mode;
    sfx.pop();
    scan.classList.remove("hidden");
    scanning = true;
    $("#scanTop", el).textContent = label;
    $("#scanFill", el).style.width = "0%";
    $("#scanPerfect", el).classList.add("hidden");
    $("#scanStatus", el).textContent = "こびとが しらべてるよ…";
    lastCount = -1;
    kobitoSay("scan", $("#scanBubble", el));
    try {
      await startCamera(video);
      if (!scanning) stopCamera(video);
    } catch (e) {
      $("#scanFallback", el).classList.remove("hidden");
      video.classList.add("hidden");
    }
    startAt = performance.now();
    const dur = mode === "final" ? (K.scanDurationMs || 6000) : (K.teamScanMs || 4000);
    beepTimer = setInterval(() => sfx.scanBeep(), 500);
    timer = setInterval(() => {
      const p = Math.min(1, (performance.now() - startAt) / dur);
      $("#scanFill", el).style.width = `${p * 100}%`;
      const left = Math.ceil((dur - (performance.now() - startAt)) / 1000);
      if (left <= 3 && left >= 1 && left !== lastCount) {
        lastCount = left;
        const c = $("#scanCount", el);
        c.textContent = left;
        c.className = "scan-count pop-in";
        sfx.count();
      }
      if (p >= 1) scanDone();
    }, 50);
  };

  const scanDone = async () => {
    const mode = scanMode;
    stopScan();
    $("#scanFill", el).style.width = "100%";
    $("#scanPerfect", el).classList.remove("hidden");
    $("#scanStatus", el).textContent = "かんりょう！";
    $("#scanCount", el).classList.add("hidden");
    sfx.perfect();
    vibrate([50, 50, 50]);
    confetti.burst(window.innerWidth / 2, window.innerHeight * 0.4, 60);
    await sleep(1100);
    if (!alive) return;
    $("#scanPerfect", el).classList.add("hidden");
    if (mode === "final") {
      await kobitoSay("ok", $("#scanBubble", el));
      await sleep(500);
      if (!alive) return;
      scan.classList.add("hidden");
      finish();
    } else {
      await kobitoSay("teamOk", $("#scanBubble", el));
      await sleep(300);
      if (!alive) return;
      scan.classList.add("hidden");
      teamClear(mode);
    }
  };

  // ---- チーム クリア ----
  const markTeam = id => {
    const t = $(`#team-${id}`, el);
    t.classList.add("cleared");
    t.querySelector(".team-btn").disabled = true;
  };
  const teamClear = id => {
    prog[id] = true; saveProg();
    markTeam(id);
    sfx.correct();
    if (prog.red && prog.blue) setTimeout(() => alive && openBag(), 1200);
  };

  // ---- くろい ふくろ ----
  const openBag = async () => {
    phase = "bag";
    const L = $("#bagLayer", el);
    L.classList.remove("hidden");
    walk($("#bSteps", el), 40, 52, [90, 76]);
    sfx.fanfare();
    await Promise.all([kobitoSay("bag", $("#bagBubble", el)), sleep(1500)]);
    if (!alive) return;
    $("#bagOpen", el).classList.remove("hidden");
  };
  const startFinal = () => {
    phase = "final";
    prog.bag = true; saveProg();
    $("#bagLayer", el).classList.add("hidden");
    showPhase("phFinal");
    clearInterval(stepTimer);
    finalStart = performance.now();
    hinted = false;
    const total = (K.finalHintSec || 180) * 1000;
    clearInterval(hintTimer);
    hintTimer = setInterval(() => {
      const p = Math.min(1, (performance.now() - finalStart) / total);
      $("#fFill", el).style.width = `${(1 - p) * 100}%`;
      if (p >= 1 && !hinted) {
        hinted = true;
        $("#fFill", el).classList.add("hint");
        $("#fHint", el).classList.add("show");
        kobitoSay("hint", $("#fBubble", el));
      }
    }, 500);
  };

  // ---- カギを はこんで くる → カギ② ----
  const carryKey = async () => {
    const c = $("#carry", el);
    c.classList.remove("hidden");
    const key = $("#carryKey", el);
    key.classList.add("go");
    walk($("#cSteps", el), 92, 52, [86, 82]);
    setTimeout(() => alive && walk($("#cSteps", el), 76, 50, [88, 84]), 1300);
    await Promise.all([kobitoSay("key", $("#carryBubble", el)), sleep(3200)]);
    if (!alive) return;
    key.classList.add("arrive");
    sfx.perfect();
    setTimeout(() => { if (alive) { store.remove("key2prog"); showUnlock(2, 4); } }, 900);
  };
  const finish = () => {
    if (finished) return; finished = true;
    clearInterval(hintTimer); clearInterval(stepTimer);
    carryKey();
  };

  // ---- ボタン ----
  $("#foundBox", el).addEventListener("click", () => { sfx.correct(); clearInterval(stepTimer); phase = "teams"; showPhase("phTeams"); });
  el.querySelectorAll(".team-btn").forEach(b => b.addEventListener("click", () => {
    const id = b.dataset.team;
    if (prog[id]) return;
    beginScan(id, `${K.teams[id].label}の かたちを みせてね！`);
  }));
  $("#bagOpen", el).addEventListener("click", () => { sfx.correct(); startFinal(); });
  $("#done", el).addEventListener("click", () => { if (!finished) beginScan("final", "こびとたちに みせてね！"); });
  $("#scanBack", el).addEventListener("click", () => {
    sfx.erase(); stopScan(); stopKobito(); scan.classList.add("hidden");
  });
  $("#boxThumb", el)?.addEventListener("click", () => { sfx.pop(); $("#boxZoom", el).classList.remove("hidden"); });
  $("#boxZoom", el).addEventListener("click", () => { sfx.erase(); $("#boxZoom", el).classList.add("hidden"); });
  $("#kGlass", el).addEventListener("click", () => {
    const b = $("#kLandBubble", el);
    b.innerHTML = "ちいさすぎて<br>みえないよ〜！";
    b.classList.remove("kb-show"); void b.offsetWidth; b.classList.add("kb-show");
    sfx.chirp(6); walk($("#kSteps", el), 52, 58, [90, 74]);
  });

  // ---- はじまり（とちゅうから なら つづきから） ----
  if (prog.bag) { startFinal(); }
  else if (prog.red || prog.blue) {
    showPhase("phTeams");
    ["red", "blue"].forEach(id => prog[id] && markTeam(id));
    if (prog.red && prog.blue) openBag();
  } else {
    showPhase("phBox");
    kuroScene($("#s3", el), CONFIG.kuro.afterKey1, { doneLabel: "はこを さがしに いく！" })
      .then(() => { if (alive) ambient($("#kLand", el), $("#kSteps", el)); });
  }

  return {
    cleanup: () => { alive = false; stopScan(); clearInterval(stepTimer); clearInterval(hintTimer); stopKobito(); },
    skip: () => {
      // 1かいめ：いまの だんかいを クリア ／ さいごは カギへ
      if (finished) return;
      if (phase === "intro" || phase === "teams") {
        phase = "teams"; showPhase("phTeams");
        ["red", "blue"].forEach(id => { prog[id] = true; markTeam(id); });
        saveProg(); stopScan(); scan.classList.add("hidden"); openBag();
      } else if (phase === "bag") startFinal();
      else { stopScan(); scan.classList.add("hidden"); finish(); }
    }
  };
}

// =============================================================
//  画面4  カギ③  まちがいさがし（クロサンタが しゃしんに いたずら）
//  しゃしんは 管理画面で とうろく（スマホの 中だけ）。なければ おためし用の え
// =============================================================
const DIFF_MAX = 5;

async function loadDiffPairs() {
  const pairs = [];
  for (let i = 1; i <= DIFF_MAX; i++) {
    const [edit, orig] = await Promise.all([store.getBlob(`diff-edit-${i}`), store.getBlob(`diff-orig-${i}`)]);
    const meta = (store.load("diffMeta", {}) || {})[i] || {};
    if (edit && orig) pairs.push({ edit: URL.createObjectURL(edit), orig: URL.createObjectURL(orig), blob: true,
      type: meta.type === "photo" ? "photo" : "room", who: Number.isInteger(meta.who) ? meta.who : null });
  }
  return { pairs, demo: pairs.length === 0 };
}

function screen4(el) {
  const names = getNames();
  const hintSec = (CONFIG.key3 && CONFIG.key3.hintAfterSec) || 30;
  el.innerHTML = `
    <section class="screen s4 land">
      <div class="col col-l diff-col">
        <div class="diff-photo" id="dPhoto">
          <div class="dp-inner" id="dpInner">
            <img id="imgOrig" alt="" draggable="false">
            <img id="imgEdit" alt="" draggable="false">
          </div>
          <div class="dp-note">2ほんの ゆびで おおきく できるよ</div>
          <div class="dp-ok hidden" id="dpOk">せいかい！</div>
        </div>
      </div>
      <div class="col col-r diff-side">
        <div class="mission-head"><span class="mh-num">3</span><span>3つめの カギ</span></div>
        <div class="diff-count" id="dCount"></div>
        <div class="diff-turn" id="dTurn"></div>
        <div class="diff-ask" id="dAsk">しゃしんの <b>へんな ところ</b>を みつけて、<br><b>ほんもの</b>に タッチしてきてね！</div>
        <div class="diff-timer"><div class="dt-fill" id="dtFill"></div></div>
        <div class="diff-hint hidden" id="dHint">💡 ヒントタイム！<br>みんなで「あつい・つめたい」で おしえてあげて！</div>
        <button class="btn btn-green btn-xl" id="dFound">みつけた！</button>
        <div class="papa-note" id="dFoundNote">ほんものに タッチできたら おしてね</div>
        <button class="btn btn-gold hidden" id="dNext"></button>
      </div>

      <div class="diff-rules hidden" id="dNoPhoto">
        <div class="dr-card">
          <div class="dr-title">📸 しゃしんが まだ ありません</div>
          <div class="dr-sub" style="font-size:16px;opacity:1">（パパへ）管理画面「7. まちがいさがしの しゃしん」で<br>もとの写真と いたずら写真を とうろく してください。<br>本番前の 練習なら「強制クリア」で 先へ すすめます。</div>
        </div>
      </div>
      <div class="diff-rules hidden" id="dRules">
        <div class="dr-card">
          <div class="dr-title">📸 まちがいさがし</div>
          <ol class="dr-list">
            <li>じゅんばんに <b>1にん 1もん</b>！</li>
            <li>しゃしんの <b>へんな ところ</b>を みつけよう！</li>
            <li>みつけたら <b>ゆびで さして</b>、ほんとうは どうなってるか いってね</li>
          </ol>
          <div class="dr-sub">こまったら、みんなで ヒントを だしてあげてね</div>
          <button class="btn btn-red btn-xl btn-pulse" id="dStart">はじめる！</button>
        </div>
      </div>
    </section>`;

  let pairs = [], qi = 0, alive = true, phase = "intro", tick = null, qStart = 0, hinted = false, demo = false;
  const urls = [];

  // ---- ピンチで おおきく ----
  const photo = $("#dPhoto", el), inner = $("#dpInner", el);
  const pts = new Map();
  let zs = 1, zx = 0, zy = 0, pinch0 = null, pan0 = null, lastTap = 0;
  const applyZoom = () => {
    const w = photo.clientWidth, h = photo.clientHeight;
    const mx = (w * (zs - 1)) / 2, my = (h * (zs - 1)) / 2;
    zx = Math.max(-mx, Math.min(mx, zx)); zy = Math.max(-my, Math.min(my, zy));
    inner.style.transform = `translate(${zx}px, ${zy}px) scale(${zs})`;
  };
  const resetZoom = () => { zs = 1; zx = zy = 0; applyZoom(); };
  photo.addEventListener("pointerdown", e => {
    photo.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch0 = { d: Math.hypot(a.x - b.x, a.y - b.y), s: zs };
    } else if (pts.size === 1) {
      pan0 = { x: e.clientX, y: e.clientY, zx, zy };
      const now = performance.now();
      if (now - lastTap < 300) { zs = zs > 1 ? 1 : 2.2; zx = zy = 0; applyZoom(); }
      lastTap = now;
    }
  });
  photo.addEventListener("pointermove", e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && pinch0) {
      const [a, b] = [...pts.values()];
      zs = Math.max(1, Math.min(4, pinch0.s * Math.hypot(a.x - b.x, a.y - b.y) / (pinch0.d || 1)));
      applyZoom();
    } else if (pts.size === 1 && pan0 && zs > 1) {
      zx = pan0.zx + (e.clientX - pan0.x); zy = pan0.zy + (e.clientY - pan0.y); applyZoom();
    }
  });
  const up = e => { pts.delete(e.pointerId); if (pts.size < 2) pinch0 = null; if (pts.size === 1) { const p = [...pts.values()][0]; pan0 = { x: p.x, y: p.y, zx, zy }; } };
  photo.addEventListener("pointerup", up);
  photo.addEventListener("pointercancel", up);

  // こたえる 子：管理画面で きめた 子 ／ きめて なければ じゅんばん
  const whoOf = k => (pairs[k] && pairs[k].who !== null && pairs[k].who !== undefined) ? pairs[k].who : k % names.length;
  const ASK = {
    room: "しゃしんの <b>へんな ところ</b>を みつけて、<br>おへやの <b>ほんもの</b>に タッチしてきてね！",
    photo: "<b>へんな ところ</b>を ゆびで さして、<br><b>ほんとうは どうなってるか</b><br>いってみて！"
  };
  const setTurn = () => {
    const i = whoOf(qi);
    $("#dAsk", el).innerHTML = ASK[pairs[qi].type] || ASK.room;
    $("#dFoundNote", el).textContent = pairs[qi].type === "photo" ? "いえたら おしてね" : "ほんものに タッチできたら おしてね";
    $("#dCount", el).innerHTML = `もんだい <b>${qi + 1}</b> / ${pairs.length}`;
    $("#dTurn", el).innerHTML = `<span class="turn-name c-${KID_COLORS[i]}">${esc(names[i])}</span>の ばん！`;
    const t = $("#dTurn", el); t.classList.remove("pop-in"); void t.offsetWidth; t.classList.add("pop-in");
  };

  const startQ = () => {
    phase = "play";
    const p = pairs[qi];
    resetZoom();
    const og = $("#imgOrig", el), ed = $("#imgEdit", el);
    og.style.visibility = "hidden";
    ed.style.transition = "none";
    ed.classList.remove("fade");
    ed.src = p.edit;
    og.src = p.orig;
    void ed.offsetWidth;
    ed.style.transition = "";
    $("#dpOk", el).classList.add("hidden");
    $("#dHint", el).classList.add("hidden");
    $("#dNext", el).classList.add("hidden");
    $("#dFound", el).classList.remove("hidden");
    $("#dFound", el).disabled = false;
    $("#dAsk", el).classList.remove("hidden");
    setTurn();
    sfx.pikon();
    hinted = false;
    qStart = performance.now();
    $("#dtFill", el).className = "dt-fill";
    clearInterval(tick);
    tick = setInterval(() => {
      const p2 = Math.min(1, (performance.now() - qStart) / (hintSec * 1000));
      $("#dtFill", el).style.width = `${(1 - p2) * 100}%`;
      if (p2 >= 1 && !hinted) {
        hinted = true;
        const h = $("#dHint", el);
        h.classList.remove("hidden"); h.classList.add("pop-in");
        $("#dtFill", el).classList.add("hint");
        sfx.pikon();
      }
    }, 200);
  };

  const found = () => {
    if (phase !== "play") return;
    phase = "found";
    clearInterval(tick);
    $("#dFound", el).disabled = true;
    resetZoom();
    // いたずらが ふわっと きえて、もとの しゃしんに もどる
    $("#imgOrig", el).style.visibility = "visible";
    $("#imgEdit", el).classList.add("fade");
    const ok = $("#dpOk", el);
    ok.classList.remove("hidden"); ok.classList.add("pop-in");
    sfx.correct();
    vibrate([40, 40, 80]);
    const r = photo.getBoundingClientRect();
    confetti.burst(r.left + r.width / 2, r.top + r.height / 2, 70);
    const lines = CONFIG.kuro.found || ["ギクッ！"];
    setTimeout(() => alive && kuroPop($(".s4", el), "giku", lines[qi % lines.length]), 700);
    setTimeout(() => {
      if (!alive) return;
      $("#dFound", el).classList.add("hidden");
      const nb = $("#dNext", el);
      if (qi < pairs.length - 1) {
        const ni = whoOf(qi + 1);
        nb.innerHTML = `つぎは ${esc(names[ni])}の ばん！ ▶`;
      } else {
        nb.innerHTML = "ぜんぶ みつけた！ 🔑";
      }
      nb.classList.remove("hidden");
    }, 1800);
  };

  const next = () => {
    sfx.pop();
    if (qi < pairs.length - 1) { qi++; startQ(); }
    else { phase = "done"; clearInterval(tick); showUnlock(3, 5); }
  };

  $("#dFound", el).addEventListener("click", found);
  $("#dNext", el).addEventListener("click", next);
  $("#dStart", el).addEventListener("click", () => {
    sfx.correct();
    $("#dRules", el).classList.add("hidden");
    startQ();
  });

  // よみこみ → クロサンタ「しゃしんに いたずら したぞ！」→ ルール
  const loaded = loadDiffPairs().then(r => {
    pairs = r.pairs; demo = r.demo;
    r.pairs.forEach(p => { if (p.blob) urls.push(p.edit, p.orig); });
    if (!alive) return;
    if (demo) { $("#dNoPhoto", el).classList.remove("hidden"); return; }
    // はじまる まえは 1もんめの しゃしんを みせておく
    $("#imgOrig", el).style.visibility = "hidden";
    $("#imgOrig", el).src = pairs[0].orig;
    $("#imgEdit", el).src = pairs[0].edit;
    return kuroScene($(".s4", el), CONFIG.kuro.afterKey2, { doneLabel: "まちがいさがしを する！" });
  });
  loaded.then(() => {
      if (!alive || demo) return;
      $("#dRules", el).classList.remove("hidden");
      $("#dRules", el).classList.add("pop-in");
    });

  return {
    cleanup: () => { alive = false; clearInterval(tick); urls.forEach(u => URL.revokeObjectURL(u)); },
    skip: () => {
      loaded.then(() => {
        if (!alive) return;
        $("#dRules", el).classList.add("hidden");
        $("#dNoPhoto", el).classList.add("hidden");
        phase = "done"; clearInterval(tick); showUnlock(3, 5);
      });
    }
  };
}

// =============================================================
//  画面5  おいわいの うた（YouTube：Nest Hub か この スマホ）
// =============================================================
const ORNAMENTS = [
  [50, 30, "red"], [42, 42, "gold"], [58, 44, "blue"], [35, 56, "pink"], [52, 58, "red"],
  [66, 57, "gold"], [30, 71, "blue"], [45, 73, "gold"], [60, 72, "pink"], [72, 70, "red"]
];

function treeSVG() {
  return `<svg viewBox="0 0 100 100" class="tree-svg" aria-hidden="true">
    <rect x="45" y="82" width="10" height="12" rx="2" fill="#8b5a2b"/>
    <polygon points="50,14 70,40 30,40" fill="#2a9d5c"/>
    <polygon points="50,26 78,60 22,60" fill="#23894f"/>
    <polygon points="50,42 86,84 14,84" fill="#1f7a46"/>
    ${ORNAMENTS.map(([x, y, c], i) => `<circle class="orn orn-${c}" data-i="${i}" cx="${x}" cy="${y}" r="3.6"/>`).join("")}
    <polygon class="tree-star" points="50,3 53,10.5 61,11 55,16 57,24 50,19.5 43,24 45,16 39,11 47,10.5"/>
  </svg>`;
}

// YouTube の リンク（いろいろな かたち）から 動画ID を とりだす
export function youtubeId(url) {
  const s = String(url || "").trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|vid:|youtu\.be\/|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})/);
  return m ? m[1] : "";
}
export function songVideo() {
  const saved = store.load("songVideo", null);
  return saved && saved.id ? saved : { id: youtubeId(CONFIG.song.youtube), title: CONFIG.song.songTitle };
}

let ytApiPromise = null;
function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) try { prev(); } catch (e) {} resolve(window.YT); };
    const sc = document.createElement("script");
    sc.src = "https://www.youtube.com/iframe_api";
    sc.onerror = () => { ytApiPromise = null; reject(new Error("youtube api")); };
    document.head.appendChild(sc);
    setTimeout(() => reject(new Error("timeout")), 12000);
  });
  return ytApiPromise;
}

function screen5(el) {
  const video = songVideo();
  el.innerHTML = `
    <section class="screen s5 land">
      <div class="col col-l">
        <div class="tree-wrap" id="treeWrap">${treeSVG()}<div class="notes" id="notes"></div></div>
        <img class="s5-kuro" src="${KURO_IMG.naki}" alt="">
      </div>
      <div class="col col-r">
        <div class="mission-head"><span class="mh-num">🎉</span><span>おいわい</span></div>
        <div class="big-title">クロサンタも いっしょに<br>みんなで うたおう！</div>
        <div class="song-card">🎵「${esc(video.title || "クリスマスソング")}」🎵</div>
        <div class="song-btns">
          <button class="btn btn-red btn-pulse" id="singHub">📺 Nest Hub で ながす</button>
          <button class="btn btn-blue" id="sing">▶ この スマホで ながす</button>
        </div>
        <div class="papa-note hidden" id="hubNote">（パパへ）YouTube が ひらいたら、右上の キャストボタンで Nest Hub を えらんでね。<br>うたい おわったら この がめんに もどって ↓ を おしてね</div>
        <button class="btn btn-green hidden" id="singDone">うたい おわった！</button>
        <div class="delivered hidden" id="delivered">すてきな うたごえが<br>とどいたよ！</div>
      </div>

      <div class="yt-layer hidden" id="ytLayer">
        <div class="yt-box"><div id="ytPlayer"></div></div>
        <div class="yt-msg hidden" id="ytMsg">どうがが ながせなかったよ…<br>みんなで げんきに うたってね！</div>
        <button class="btn btn-green yt-done" id="ytDone">うたい おわった！</button>
      </div>
    </section>`;

  let player = null, finished = false, alive = true, noteTimer = null;
  const orns = [...el.querySelectorAll(".orn")];

  const spawnNote = () => {
    const n = document.createElement("span");
    n.className = "note";
    n.textContent = ["♪", "♫", "♬", "⭐", "♪"][Math.floor(Math.random() * 5)];
    n.style.left = `${10 + Math.random() * 80}%`;
    n.style.setProperty("--drift", `${(Math.random() - 0.5) * 80}px`);
    n.style.color = ["#ffc93c", "#ff8fb1", "#4cc9f0", "#fff", "#7be0a3"][Math.floor(Math.random() * 5)];
    $("#notes", el)?.appendChild(n);
    setTimeout(() => n.remove(), 2600);
  };

  const closeVideo = () => {
    try { player && player.stopVideo && player.stopVideo(); } catch (e) {}
    try { player && player.destroy && player.destroy(); } catch (e) {}
    player = null;
    $("#ytLayer", el).classList.add("hidden");
    document.body.classList.remove("in-call");
  };

  // うたい おわったら：ツリーが ひかって エンディングへ
  const finish = () => {
    if (finished) return; finished = true;
    closeVideo();
    $(".song-btns", el).classList.add("hidden");
    $("#hubNote", el).classList.add("hidden");
    $("#singDone", el).classList.add("hidden");
    $("#delivered", el).classList.remove("hidden");
    $("#treeWrap", el).classList.add("singing");
    noteTimer = setInterval(spawnNote, 300);
    orns.forEach((o, i) => setTimeout(() => { if (alive) { o.classList.add("lit"); sfx.twinkle(); } }, 150 + i * 160));
    setTimeout(() => {
      if (!alive) return;
      el.querySelector(".tree-star").classList.add("lit");
      $("#treeWrap", el).classList.add("glow");
      sfx.fanfare();
      confetti.burst(window.innerWidth * 0.3, window.innerHeight * 0.4, 90);
    }, 150 + orns.length * 160 + 200);
    setTimeout(() => alive && goTo(6), 5200);
  };

  const showError = () => {
    $("#ytMsg", el).classList.remove("hidden");
    $("#ytPlayer", el).style.visibility = "hidden";
  };

  const play = async () => {
    sfx.pop();
    $("#ytLayer", el).classList.remove("hidden");
    document.body.classList.add("in-call"); // 動画の うえに カギを ださない
    $("#singDone", el).classList.remove("hidden");
    if (!video.id) { showError(); return; }
    try {
      const YT = await loadYouTubeApi();
      if (!alive || finished) return;
      player = new YT.Player("ytPlayer", {
        videoId: video.id,
        width: "100%", height: "100%",
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1, fs: 0, iv_load_policy: 3 },
        events: {
          onReady: e => { try { e.target.playVideo(); } catch (err) {} },
          onStateChange: e => { if (e.data === YT.PlayerState.ENDED) finish(); },
          onError: () => showError()
        }
      });
    } catch (e) {
      showError();
    }
  };

  $("#sing", el).addEventListener("click", play);
  // Nest Hub：おなじ 動画を YouTube アプリで ひらく → キャストボタンで Nest Hub へ
  $("#singHub", el).addEventListener("click", () => {
    sfx.pop();
    $(".s5", el).classList.add("hub-on");
    $("#hubNote", el).classList.remove("hidden");
    $("#singDone", el).classList.remove("hidden");
    $("#singDone", el).classList.add("btn-pulse");
    if (video.id) window.open(`https://www.youtube.com/watch?v=${video.id}`, "_blank");
  });
  $("#singDone", el).addEventListener("click", () => { sfx.correct(); finish(); });
  $("#ytDone", el).addEventListener("click", () => { sfx.correct(); finish(); });
  kuroScene($(".s5", el), CONFIG.kuro.afterKey3, { doneLabel: "みんなで うたおう！", entrance: "soft" });

  return {
    cleanup: () => { alive = false; clearInterval(noteTimer); closeVideo(); },
    skip: () => finish()
  };
}

// =============================================================
//  画面6  エンディング
// =============================================================
function screen6(el) {
  const E = CONFIG.ending;
  const word = [...(E.magicWord || "めりーくりすます")];
  const rev = word.map((ch, i) => ({ ch, i })).reverse();
  el.innerHTML = `
    <section class="screen s6 land">
      <div class="col col-l">
        <div class="clear-title">ミッション<br>クリア！</div>
        <div class="clear-keys"><span>🔑</span><span>🔑</span><span>🔑</span></div>
        <div class="end-santa">${santaImg("smile")}</div>
      </div>
      <div class="col col-r">
        <div class="end-msg">${nl2br(E.message)}</div>
        <div class="final-card magic-card hidden" id="magic">
          <div class="final-title">🎁 さいごの まほうの ことば 🎁</div>
          <div class="magic-intro" id="mIntro">${nl2br(E.magicIntro || "")}</div>
          <div class="magic-letters" id="mLetters">${rev.map(o => `<span data-i="${o.i}">${esc(o.ch)}</span>`).join("")}</div>
          <div class="magic-dir" id="mDir">← うしろから よむよ</div>
          <button class="btn btn-red btn-pulse" id="mGo">わかった！</button>
          <div class="magic-call hidden" id="mCall">${nl2br(E.magicCall || "")}<b>「メリー クリスマス！」</b></div>
        </div>
        <div class="papa-note hidden" id="mPapa">${esc(E.papaNote || "")}</div>
        <button class="btn btn-gold hidden" id="mDone">🎁 プレゼントが とどいた！</button>
        <p class="guide hidden" id="mGuide">がめんを タッチすると かみふぶきが でるよ！</p>
      </div>
      <div class="merry hidden" id="merry">メリー<br>クリスマス！</div>
    </section>`;
  sfx.fanfare();
  vibrate([100, 60, 100, 60, 300]);
  confetti.rain(5000);
  const timers = [];
  const at = (ms, fn) => timers.push(setTimeout(fn, ms));
  at(2600, () => { $(".s6", el).classList.add("magic-on"); const m = $("#magic", el); m.classList.remove("hidden"); m.classList.add("pop-in"); sfx.pikon(); });

  // わかった！ → もじが ただしい じゅんばんに ならびかわる
  $("#mGo", el).addEventListener("click", e => {
    e.stopPropagation();
    sfx.pop();
    $("#mGo", el).classList.add("hidden");
    $("#mDir", el).classList.add("hidden");
    const box = $("#mLetters", el);
    const spans = [...box.children];
    const first = new Map(spans.map(sp => [sp, sp.getBoundingClientRect()]));
    spans.sort((x, y) => x.dataset.i - y.dataset.i).forEach(sp => box.appendChild(sp));
    spans.forEach(sp => {
      const a0 = first.get(sp), a1 = sp.getBoundingClientRect();
      sp.style.transition = "none";
      sp.style.transform = `translate(${a0.left - a1.left}px, ${a0.top - a1.top}px)`;
    });
    void box.offsetWidth;
    spans.forEach((sp, k) => {
      sp.style.transition = `transform .9s cubic-bezier(.3, 1.4, .5, 1) ${k * 60}ms`;
      sp.style.transform = "";
      at(k * 60 + 300, () => sfx.key(k + 2));
    });
    at(1500, () => {
      box.classList.add("done");
      sfx.correct();
      $(".s6", el).classList.add("called");
      const c = $("#mCall", el); c.classList.remove("hidden"); c.classList.add("pop-in");
    });
    at(3200, () => { $("#mPapa", el).classList.remove("hidden"); $("#mDone", el).classList.remove("hidden"); });
  });

  // プレゼントが とどいたら おおきく メリークリスマス
  $("#mDone", el).addEventListener("click", e => {
    e.stopPropagation();
    $("#mDone", el).classList.add("hidden");
    $("#mPapa", el).classList.add("hidden");
    $("#mGuide", el).classList.remove("hidden");
    const m = $("#merry", el); m.classList.remove("hidden"); m.classList.add("pop-in");
    at(3500, () => m.classList.add("hidden"));
    sfx.fanfare();
    vibrate([100, 60, 100, 60, 300]);
    confetti.rain(9000);
  });

  const onTap = e => { confetti.burst(e.clientX, e.clientY, 40); sfx.twinkle(); };
  el.addEventListener("pointerdown", onTap);
  return { cleanup: () => { timers.forEach(clearTimeout); el.removeEventListener("pointerdown", onTap); confetti.stop(); } };
}

const SCREENS = [screen0, screen1, screen2, screen3, screen4, screen5, screen6];

// =============================================================
//  ゆき・かみふぶき・タッチの キラキラ
// =============================================================
function initSnow() {
  const cv = $("#snow"); const g = cv.getContext("2d");
  let w, h, flakes;
  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    w = window.innerWidth; h = window.innerHeight;
    cv.width = w * dpr; cv.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener("resize", resize);
  flakes = Array.from({ length: 50 }, () => ({
    x: Math.random() * w, y: Math.random() * h, r: 1 + Math.random() * 3,
    s: 0.3 + Math.random() * 0.9, d: Math.random() * Math.PI * 2
  }));
  const draw = () => {
    if (document.visibilityState === "visible") {
      g.clearRect(0, 0, w, h);
      g.fillStyle = "rgba(255,255,255,0.85)";
      for (const f of flakes) {
        f.y += f.s; f.d += 0.01; f.x += Math.sin(f.d) * 0.4;
        if (f.y > h + 5) { f.y = -5; f.x = Math.random() * w; }
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, Math.PI * 2); g.fill();
      }
    }
    requestAnimationFrame(draw);
  };
  draw();
}

const confetti = (() => {
  const cv = $("#confetti"); const g = cv.getContext("2d");
  const COLORS = ["#e63946", "#ffc93c", "#2a9d5c", "#4cc9f0", "#ff8fb1", "#ffffff"];
  let parts = [], running = false, rainUntil = 0, w = 0, h = 0;
  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    w = window.innerWidth; h = window.innerHeight;
    cv.width = w * dpr; cv.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize(); window.addEventListener("resize", resize);
  const add = (x, y, vx, vy) => parts.push({
    x, y, vx, vy, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3,
    w: 6 + Math.random() * 6, h: 4 + Math.random() * 6, c: COLORS[Math.floor(Math.random() * COLORS.length)], life: 0
  });
  const loop = () => {
    g.clearRect(0, 0, w, h);
    if (performance.now() < rainUntil) for (let i = 0; i < 3; i++) add(Math.random() * w, -10, (Math.random() - 0.5) * 2, 2 + Math.random() * 2);
    parts.forEach(p => {
      p.vy += 0.12; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life++;
      g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.life * 0.1)) + 1); g.restore();
    });
    parts = parts.filter(p => p.y < h + 20 && p.life < 400);
    if (parts.length || performance.now() < rainUntil) requestAnimationFrame(loop);
    else { running = false; g.clearRect(0, 0, w, h); }
  };
  const ensure = () => { if (!running) { running = true; requestAnimationFrame(loop); } };
  return {
    burst(x, y, n = 50) {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2, s = 3 + Math.random() * 7;
        add(x, y, Math.cos(a) * s, Math.sin(a) * s - 4);
      }
      ensure();
    },
    rain(ms) { rainUntil = performance.now() + ms; ensure(); },
    stop() { rainUntil = 0; parts = []; }
  };
})();

function initSparkles() {
  const ICONS = ["⭐", "✨", "❄️", "💖", "⭐"];
  document.addEventListener("pointerdown", e => {
    if (e.target.closest("#admin-root")) return;
    if (fxLayer.childElementCount > 40) return;
    for (let i = 0; i < 5; i++) {
      const s = document.createElement("span");
      s.className = "spark";
      s.textContent = ICONS[Math.floor(Math.random() * ICONS.length)];
      const a = Math.random() * Math.PI * 2, d = 30 + Math.random() * 40;
      s.style.left = `${e.clientX}px`; s.style.top = `${e.clientY}px`;
      s.style.setProperty("--dx", `${Math.cos(a) * d}px`);
      s.style.setProperty("--dy", `${Math.sin(a) * d}px`);
      fxLayer.appendChild(s);
      setTimeout(() => s.remove(), 700);
    }
  }, { passive: true });
}

// =============================================================
//  Wake Lock・戻る防止・Service Worker
// =============================================================
let wakeLock = null;
async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener?.("release", () => { wakeLock = null; });
    }
  } catch (e) { /* 取れなくても動く */ }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.started) {
    requestWakeLock();
    try { getCtx().resume(); } catch (e) { /* noop */ }
  }
});
// 音が止まっていたら、タッチのたびに再開を試みる
document.addEventListener("pointerdown", () => {
  if (state.started) { try { const c = getCtx(); if (c.state !== "running") c.resume(); } catch (e) { /* noop */ } }
}, { passive: true });

function initBackGuard() {
  try {
    history.replaceState({ guard: 0 }, "");
    history.pushState({ guard: 1 }, "");
    window.addEventListener("popstate", () => history.pushState({ guard: 1 }, ""));
  } catch (e) { /* noop */ }
}

function initSW() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(e => console.warn("SW", e));
  // 新しいバージョンが入ったら、スタート画面のときだけ自動で読みなおす
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloaded || state.stage !== 0 || state.started) return;
    reloaded = true; location.reload();
  });
}

// 途中から（リロードされたとき）は、タッチで音を解禁してから再開
function showResume() {
  overlayEl.className = "show";
  overlayEl.innerHTML = `
    <div class="resume-card">
      <div class="resume-emoji">${santaImg("smile", "resume-santa")}</div>
      <div>ミッションの つづきから はじめるよ！</div>
      <button class="btn btn-green btn-xl btn-pulse" id="resumeBtn">▶ つづきから</button>
    </div>`;
  $("#resumeBtn", overlayEl).addEventListener("click", async () => {
    await startSession();
    goTo(state.stage);
  });
}

// =============================================================
//  起動
// =============================================================
document.addEventListener("contextmenu", e => e.preventDefault());
initSnow();
initSparkles();
initBackGuard();
initSW();

initAdmin({
  getStage: () => state.stage,
  goTo: n => { state.misses = n === 0 ? 0 : state.misses; store.remove("key2prog"); goTo(n); },
  skip: skipCurrent,
  cornerTap: () => { if (current.cornerTap) current.cornerTap(); },
  reset: () => {
    state.misses = 0; store.save("misses", 0);
    store.remove("key2prog");
    state.started = false;
    goTo(0);
  },
  refresh: () => goTo(state.stage),
  ensureAudio: () => unlockAudio(),
  getNames
});

updateHud();
if (state.stage === 0) goTo(0);
else { updateHud(); showResume(); }
