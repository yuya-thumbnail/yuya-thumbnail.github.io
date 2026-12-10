/* スクショ保存機能（X投稿用）
   - 各カードの「画像で保存」: そのカード（サムネ・再生時間・タイトル・チャンネル名・再生数／投稿日）を PNG で保存
   - 「この画面を保存」: 今の表示状態（PC/スマホ・ダーク/ライト・ジャンル）のままグリッド全体を PNG で保存
   ライブラリ: html-to-image 1.11.13（vendor/、MIT）
   file:// 対策: サムネ画像は images-data.js の base64 データURIに差し替えてから書き出します。 */
/* ===== オーナーモードの合言葉 =====
   URL に ?owner=（この合言葉） を付けて開くと、保存ボタンが表示されます。
   ?owner=off で解除。合言葉を変えるときは、この1行だけ書き換えてください。
   ※静的サイトでの簡易的な出し分けで、本当の認証ではありません。 */
var OWNER_PASSPHRASE = "yuya";
var OWNER_STORAGE_KEY = "gallery-owner";

(function () {
  "use strict";

  /* ---------- オーナーモード判定（描画前に実行） ---------- */
  function readOwnerParam() {
    var search = location.search || "";
    var m = /[?&]owner=([^&#]*)/.exec(search);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }
  function removeOwnerParamFromUrl() {
    try {
      if (!window.history || !history.replaceState) return;
      var search = location.search || "";
      if (!/[?&]owner=/.test(search)) return;
      var kept = search.replace(/^\?/, "").split("&").filter(function (p) {
        return p !== "" && !/^owner(=|$)/.test(p);
      });
      var next = location.pathname + (kept.length ? "?" + kept.join("&") : "") + (location.hash || "");
      history.replaceState(history.state, "", next);
    } catch (e) { /* file:// などで使えない場合はそのまま */ }
  }
  function detectOwner() {
    var param = readOwnerParam();
    var owner = false;
    if (param === OWNER_PASSPHRASE) {
      owner = true;
      try { localStorage.setItem(OWNER_STORAGE_KEY, "1"); } catch (e) {}
    } else if (param === "off") {
      owner = false;
      try { localStorage.removeItem(OWNER_STORAGE_KEY); } catch (e) {}
    } else {
      try { owner = localStorage.getItem(OWNER_STORAGE_KEY) === "1"; } catch (e) { owner = false; }
    }
    if (param !== null) removeOwnerParamFromUrl();
    if (owner) document.documentElement.setAttribute("data-owner", "on");
    else document.documentElement.removeAttribute("data-owner");
    return owner;
  }
  var isOwner = detectOwner();

  function initSaveFeature() {

  var PIXEL_RATIO = 2;
  var GENRE_SLUG = { "副業": "fukugyo", "美容": "biyou", "医療": "iryo", "グルメ": "gourmet", "ビジネス": "business", "投資": "invest", "学習・テック": "tech" };

  var statusEl = document.getElementById("save-status");
  var screenBtn = document.getElementById("save-screen");
  var stage = document.getElementById("stage");
  var device = document.getElementById("device");
  var statusTimer = null;
  var busy = false;

  function showStatus(msg, kind) {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.setAttribute("data-kind", kind || "info");
    statusEl.hidden = false;
    clearTimeout(statusTimer);
    if (kind !== "error") statusTimer = setTimeout(function () { statusEl.hidden = true; }, 6000);
  }

  function currentTheme() {
    var t = document.documentElement.getAttribute("data-theme");
    if (t === "dark" || t === "light") return t;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function dataUriFor(src) {
    var map = window.IMAGE_DATA || {};
    if (!src || src.indexOf("data:") === 0) return null;
    var path = src;
    try { path = decodeURIComponent(new URL(src, location.href).pathname); } catch (e) {}
    var i = path.indexOf("/images/");
    var key = i >= 0 ? path.slice(i + 1) : path;
    return map[key] || map[src] || null;
  }

  function waitImages(root) {
    var imgs = Array.prototype.slice.call(root.querySelectorAll("img"));
    return Promise.all(imgs.map(function (img) {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      if (img.decode) return img.decode().catch(function () {});
      return new Promise(function (res) { img.onload = img.onerror = res; });
    }));
  }

  /* 画面外に置いたステージに複製を入れて書き出す。
     複製側では保存ボタンを取り除き、画像をデータURIに差し替える。 */
  function renderClone(source, opts) {
    opts = opts || {};
    var rect = source.getBoundingClientRect();
    var width = Math.ceil(rect.width);

    var host = document.createElement("div");
    host.className = "capture-host";
    host.setAttribute("aria-hidden", "true");
    // スマホ表示プレビューのときは、スマホ枠の見た目（stage）ごと複製する
    var clone = source.cloneNode(true);
    clone.style.width = width + "px";
    clone.style.maxWidth = "none";
    clone.style.margin = "0";
    // スマホ枠の見た目は .stage[data-preview="phone"] が前提なので、複製を同じ条件の入れ物に入れる
    var frame = null;
    if (source === device && stage.getAttribute("data-preview") === "phone") {
      frame = document.createElement("div");
      frame.className = "stage capture-stage";
      frame.setAttribute("data-preview", "phone");
      frame.appendChild(clone);
    }

    Array.prototype.forEach.call(clone.querySelectorAll(".card-actions, .save-btn"), function (n) { n.remove(); });
    Array.prototype.forEach.call(clone.querySelectorAll("img"), function (img) {
      var uri = dataUriFor(img.getAttribute("src"));
      img.loading = "eager";
      if (uri) img.setAttribute("src", uri);
    });
    // ホバー中の拡大を複製に持ち込まない
    Array.prototype.forEach.call(clone.querySelectorAll(".thumb img"), function (img) { img.style.transform = "none"; });

    host.appendChild(frame || clone);
    document.body.appendChild(host);

    var bg = opts.backgroundColor || getComputedStyle(document.body).backgroundColor;

    return waitImages(clone).then(function () {
      if (document.fonts && document.fonts.ready) return document.fonts.ready;
    }).then(function () {
      return window.htmlToImage.toBlob(clone, {
        pixelRatio: PIXEL_RATIO,
        backgroundColor: bg,
        cacheBust: false,
        skipFonts: true // Webフォントを使っていないので不要（file:// で styles.css を読みに行ってコンソールに出るメッセージも防ぐ）
      });
    }).then(function (blob) {
      host.remove();
      if (!blob) throw new Error("empty blob");
      return blob;
    }, function (err) {
      host.remove();
      throw err;
    });
  }

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }

  function safeName(s) {
    return String(s || "").replace(/[\\/:*?"<>|\s]+/g, "-");
  }

  function libraryMissing() {
    return !(window.htmlToImage && typeof window.htmlToImage.toBlob === "function");
  }

  function saveCard(id, btn) {
    if (busy) return;
    var item = document.querySelector('.card-item[data-id="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
    var card = item && item.querySelector(".card");
    if (!card) { showStatus("保存できませんでした：カードが見つかりません。", "error"); return; }
    if (libraryMissing()) { showStatus("保存できませんでした：保存用ライブラリ（vendor/html-to-image.js）が読み込めていません。", "error"); return; }
    busy = true;
    if (btn) btn.disabled = true;
    showStatus("画像を作成しています…", "info");
    renderClone(card).then(function (blob) {
      var name = safeName(id) + ".png";
      download(blob, name);
      showStatus("「" + name + "」を保存しました。", "ok");
    }).catch(function (err) {
      console.error(err);
      showStatus("画像の保存に失敗しました。ページを再読み込みして、もう一度お試しください。", "error");
    }).then(function () {
      busy = false;
      if (btn) btn.disabled = false;
    });
  }

  function screenFileName() {
    var preview = stage.getAttribute("data-preview") === "phone" ? "sp" : "pc";
    var theme = currentTheme();
    var chip = document.querySelector('.chip[aria-pressed="true"]');
    var genre = chip ? chip.getAttribute("data-genre") : "all";
    var parts = ["gallery", preview, theme];
    if (genre && genre !== "all") {
      var slug = GENRE_SLUG[genre] || (/^[\w-]+$/.test(genre) ? genre : "genre");
      parts.push(slug);
    }
    return parts.join("-") + ".png";
  }

  function saveScreen() {
    if (busy) return;
    if (libraryMissing()) { showStatus("保存できませんでした：保存用ライブラリ（vendor/html-to-image.js）が読み込めていません。", "error"); return; }
    busy = true;
    screenBtn.disabled = true;
    showStatus("画像を作成しています…", "info");
    // device を保存（スマホ表示プレビュー中はスマホ枠ごと、PC表示はグリッドのみ）
    var target = device;
    renderClone(target).then(function (blob) {
      var name = screenFileName();
      download(blob, name);
      showStatus("「" + name + "」を保存しました。", "ok");
    }).catch(function (err) {
      console.error(err);
      showStatus("画像の保存に失敗しました。ページを再読み込みして、もう一度お試しください。", "error");
    }).then(function () {
      busy = false;
      screenBtn.disabled = false;
    });
  }

  document.getElementById("grid").addEventListener("click", function (e) {
    if (!isOwner) return;
    var b = e.target.closest ? e.target.closest("[data-save-card]") : null;
    if (b) saveCard(b.getAttribute("data-save-card"), b);
  });
  if (screenBtn) screenBtn.addEventListener("click", function () { if (isOwner) saveScreen(); });

  } /* end initSaveFeature */

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initSaveFeature);
  else initSaveFeature();
})();
