(function () {
  "use strict";

  var works = Array.isArray(window.WORKS) ? window.WORKS : [];
  var genreOrder = Array.isArray(window.GENRE_ORDER) ? window.GENRE_ORDER : [];

  var grid = document.getElementById("grid");
  var empty = document.getElementById("empty");
  var chipsEl = document.getElementById("genre-chips");
  var countEl = document.getElementById("result-count");
  var stage = document.getElementById("stage");
  var stageNote = document.getElementById("stage-note");
  var themeBtn = document.getElementById("theme-toggle");

  var state = { genre: "all", preview: "pc" };

  /* ---------- テーマ ---------- */
  var THEME_KEY = "gallery-theme";
  var mql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

  function storedTheme() {
    try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; }
  }
  function effectiveTheme() {
    var t = document.documentElement.getAttribute("data-theme") || storedTheme();
    if (t === "dark" || t === "light") return t;
    return mql && mql.matches ? "dark" : "light";
  }
  function updateThemeButton() {
    var dark = effectiveTheme() === "dark";
    themeBtn.setAttribute("aria-label", dark ? "ライトモードに切り替える" : "ダークモードに切り替える");
    themeBtn.setAttribute("aria-pressed", dark ? "true" : "false");
  }
  themeBtn.addEventListener("click", function () {
    var next = effectiveTheme() === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    updateThemeButton();
  });
  if (mql && mql.addEventListener) mql.addEventListener("change", updateThemeButton);
  updateThemeButton();

  /* ---------- 表示切り替え（PC / スマホ） ----------
     スマホ（端末の短い辺 <= 599px）では、PC表示を選ぶと viewport を width=1280 にして
     PCレイアウトを縮小表示する（index.html の head 内 GalleryView）。初期値はスマホ表示。
     PC・タブレットでは従来どおり、スマホ表示は作品グリッドをスマホ枠（390px）に入れるプレビュー。 */
  var previewBtns = Array.prototype.slice.call(document.querySelectorAll("[data-preview-set]"));
  var view = window.GalleryView || null;
  function isSmallDevice() { return !!(view && view.isSmallDevice()); }
  function setPreview(mode, persist) {
    state.preview = mode === "phone" ? "phone" : "pc";
    // スマホ本体では「スマホ枠」を重ねない（枠はPCでスマホ表示を試すためのもの）
    var stageMode = isSmallDevice() ? "pc" : state.preview;
    stage.setAttribute("data-preview", stageMode);
    stageNote.hidden = stageMode !== "phone";
    previewBtns.forEach(function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-preview-set") === state.preview ? "true" : "false");
    });
    if (view) { view.mode = state.preview; view.applyViewport(state.preview); }
    if (persist && view) view.store(state.preview);
  }
  previewBtns.forEach(function (b) {
    b.addEventListener("click", function () { setPreview(b.getAttribute("data-preview-set"), true); });
  });
  setPreview(view ? view.mode : "pc", false);

  /* ---------- ジャンル ---------- */
  function genresInUse() {
    var seen = [];
    works.forEach(function (w) {
      if (w.genre && seen.indexOf(w.genre) === -1) seen.push(w.genre);
    });
    var ordered = genreOrder.filter(function (g) { return seen.indexOf(g) !== -1; });
    seen.forEach(function (g) { if (ordered.indexOf(g) === -1) ordered.push(g); });
    return ordered;
  }
  function renderChips() {
    var list = ["all"].concat(genresInUse());
    chipsEl.innerHTML = "";
    list.forEach(function (g) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "chip tab";
      b.textContent = g === "all" ? "すべて" : g;
      b.setAttribute("data-genre", g);
      b.setAttribute("aria-pressed", state.genre === g ? "true" : "false");
      b.addEventListener("click", function () {
        state.genre = g;
        renderChips();
        renderGrid();
      });
      chipsEl.appendChild(b);
    });
  }

  /* ---------- カード ---------- */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function statsText(w) {
    var parts = [];
    if (w.views) parts.push("再生回数 " + w.views);
    if (w.ago) parts.push(w.ago);
    return parts.join("・");
  }
  function hasBefore(w) { return !!(w.before && String(w.before).trim()); }

  function makeCard(w) {
    var btn = el("button", "card");
    btn.type = "button";
    btn.setAttribute("aria-haspopup", "dialog");
    btn.setAttribute("data-id", w.id);

    var thumb = el("div", "thumb");
    var img = document.createElement("img");
    img.src = w.image;
    img.alt = w.alt || ("サムネイル：" + (w.title || ""));
    img.loading = "lazy";
    img.decoding = "async";
    img.width = 1280; img.height = 720;
    thumb.appendChild(img);
    if (w.duration) thumb.appendChild(el("span", "duration", w.duration));
    if (hasBefore(w)) thumb.appendChild(el("span", "ba-hint", "Before / After"));
    btn.appendChild(thumb);

    var row = el("div", "meta-row");
    var av = el("div", "avatar");
    var avImg = document.createElement("img");
    avImg.src = "images/avatar.jpg";
    avImg.alt = "";
    avImg.width = 400;
    avImg.height = 400;
    avImg.loading = "lazy";
    avImg.decoding = "async";
    av.appendChild(avImg);
    av.setAttribute("aria-hidden", "true");
    row.appendChild(av);
    var meta = el("div", "meta");
    meta.appendChild(el("h3", "title", w.title || ""));
    if (w.channel) meta.appendChild(el("p", "channel", w.channel));
    meta.appendChild(el("p", "stats", statsText(w)));
    row.appendChild(meta);
    btn.appendChild(row);

    btn.addEventListener("click", function () { openModal(w, btn); });

    var item = el("div", "card-item");
    item.setAttribute("data-id", w.id);
    item.appendChild(btn);
    var actions = el("div", "card-actions");
    var save = el("button", "save-btn");
    save.type = "button";
    save.setAttribute("data-save-card", w.id);
    save.setAttribute("aria-label", "「" + (w.title || w.id) + "」のカードを画像で保存");
    save.innerHTML = SAVE_ICON + "<span>画像で保存</span>";
    actions.appendChild(save);
    item.appendChild(actions);
    return item;
  }

  var SAVE_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"><path d="M12 3.5v11m0 0l-4-4m4 4l4-4M4.5 16.5v3a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function renderGrid() {
    var list = works.filter(function (w) { return state.genre === "all" || w.genre === state.genre; });
    grid.innerHTML = "";
    list.forEach(function (w) { grid.appendChild(makeCard(w)); });
    empty.hidden = list.length !== 0;
    countEl.textContent = list.length + "件";
  }

  /* ---------- チャンネル情報の「作品 n 本」（works.js の件数から自動で数える） ---------- */
  var workCountEl = document.getElementById("work-count");
  if (workCountEl) workCountEl.textContent = String(works.length);

  /* ---------- モーダル ---------- */
  var modal = document.getElementById("modal");
  var modalClose = document.getElementById("modal-close");
  var modalMedia = document.getElementById("modal-media");
  var modalImg = document.getElementById("modal-img");
  var modalDuration = document.getElementById("modal-duration");
  var compare = document.getElementById("compare");
  var compareAfter = document.getElementById("compare-after");
  var compareBefore = document.getElementById("compare-before");
  var compareRange = document.getElementById("compare-range");
  var lastTrigger = null;

  function setComparePos(v) {
    var n = Math.max(0, Math.min(100, Number(v)));
    compare.style.setProperty("--pos", n + "%");
  }
  compareRange.addEventListener("input", function () { setComparePos(compareRange.value); });

  function openModal(w, trigger) {
    lastTrigger = trigger || null;
    document.getElementById("modal-title").textContent = w.title || "";
    document.getElementById("modal-channel").textContent = w.channel || "";
    document.getElementById("modal-stats").textContent = statsText(w);
    var g = document.getElementById("modal-genre");
    g.textContent = w.genre ? "ジャンル：" + w.genre : "";
    g.hidden = !w.genre;
    modalDuration.textContent = w.duration || "";
    modalDuration.hidden = !w.duration;

    if (hasBefore(w)) {
      modalMedia.hidden = true;
      compare.hidden = false;
      compareAfter.src = w.image;
      compareAfter.alt = "アフター：" + (w.alt || w.title || "");
      compareBefore.src = w.before;
      compareBefore.alt = "ビフォー：" + (w.title || "");
      compareRange.value = 50;
      setComparePos(50);
    } else {
      compare.hidden = true;
      modalMedia.hidden = false;
      modalImg.src = w.image;
      modalImg.alt = w.alt || ("サムネイル：" + (w.title || ""));
    }

    if (typeof modal.showModal === "function") modal.showModal();
    else modal.setAttribute("open", "");
    document.body.style.overflow = "hidden";
    modalClose.focus();
  }
  function onModalClosed() {
    document.body.style.overflow = "";
    if (lastTrigger && document.contains(lastTrigger)) lastTrigger.focus();
  }
  modalClose.addEventListener("click", function () { modal.close(); });
  modal.addEventListener("close", onModalClosed);
  // 背景（backdrop）クリックで閉じる
  modal.addEventListener("click", function (e) {
    if (e.target === modal) modal.close();
  });

  /* ---------- お支払いのタイミング（works.js の PAYMENT_TIMING で変更） ---------- */
  var paymentEl = document.getElementById("payment-timing");
  if (paymentEl && typeof window.PAYMENT_TIMING === "string" && window.PAYMENT_TIMING.trim()) {
    paymentEl.textContent = window.PAYMENT_TIMING;
  }

  /* ---------- 初期化 ---------- */
  // 表示モードは上の「表示切り替え」で初期化済み（スマホはスマホ表示、PCはPC表示。保存があればそれ）
  renderChips();
  renderGrid();
})();
