/*
  ==========================================================================
  TAKAFUL.CARE - QUIZ & SCORECARD ENGINE (v1)

  One self-contained engine, no external library or CDN. Two modes:

    mode: "trivia"    -> instant right/wrong reveal after each answer,
                         running score, final tier, share + onward links.
    mode: "scorecard" -> each answer scores points (10/5/0), category totals,
                         a result tier shown FREE, then a lead form (name +
                         WhatsApp, consent not pre-ticked) unlocks the per-
                         category breakdown and weakest-category feedback.

  Lead capture reuses the same GHL webhook and E.164 phone handling as
  /js/calc-widget.js (GET, no-cors, 3s fallback). Answers are sent as ranges
  and labels only - never IC, exact income, asset values or health data.

  A page provides window.TakafulQuizConfig and mounts into
  <div class="takaful-quiz"></div>.
  ==========================================================================
*/
(function () {
  "use strict";

  var GHL_WEBHOOK_URL =
    "https://services.leadconnectorhq.com/hooks/xsyaGwI7Qtc8BigBxu9E/webhook-trigger/4712bb69-509c-4313-a11c-09ed5736ad14";
  var MAX_WAIT = 3000;

  function el(tag, attrs, html) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (attrs.hasOwnProperty(k)) n.setAttribute(k, attrs[k]); }
    if (html != null) n.innerHTML = html;
    return n;
  }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function normalisePhone(raw) {
    if (!raw) return { e164: "", digits: "" };
    var s = String(raw).replace(/[^\d+]/g, ""), e164;
    if (s.indexOf("+") === 0) { e164 = s; }
    else {
      s = s.replace(/\D/g, "");
      if (s.indexOf("60") === 0) e164 = "+" + s;
      else if (s.indexOf("0") === 0) e164 = "+6" + s;
      else if (s.length >= 9) e164 = "+60" + s;
      else e164 = raw;
    }
    return { e164: e164, digits: e164.replace(/\D/g, "") };
  }
  function sendToGHL(data, done) {
    var qs = new URLSearchParams(data).toString();
    var joiner = GHL_WEBHOOK_URL.indexOf("?") === -1 ? "?" : "&";
    var url = GHL_WEBHOOK_URL + joiner + qs;
    var finished = false;
    function finish() { if (finished) return; finished = true; done(); }
    setTimeout(finish, MAX_WAIT);
    try {
      fetch(url, { method: "GET", mode: "no-cors", keepalive: true }).then(finish).catch(finish);
    } catch (e) {
      try { new Image().src = url; } catch (e2) {}
      finish();
    }
  }
  function tierFor(tiers, score) {
    for (var i = 0; i < tiers.length; i++) {
      var t = tiers[i];
      if (score >= t.min && score <= t.max) return t;
    }
    return tiers[tiers.length - 1];
  }

  function mount() {
    var cfg = window.TakafulQuizConfig;
    var host = document.querySelector(".takaful-quiz");
    if (!cfg || !host) return;

    var state = {
      profile: {},          // profile id -> answer label (or array)
      answers: [],          // chosen option per scored question
      score: 0,
      byCat: {},            // category -> points
      i: 0,                 // current scored-question index
      phase: "intro"
    };

    // ---- resolve branching variant of a scored question -----------------
    function resolveQ(q) {
      if (!q.variantsBy || !q.variants) return q;
      var key = state.profile[q.variantsBy];
      var v = q.variants[key];
      if (!v) { // fall back to first variant
        for (var k in q.variants) { if (q.variants.hasOwnProperty(k)) { v = q.variants[k]; break; } }
      }
      var merged = {};
      for (var a in q) { if (q.hasOwnProperty(a)) merged[a] = q[a]; }
      for (var b in v) { if (v.hasOwnProperty(b)) merged[b] = v[b]; }
      return merged;
    }

    function shell(inner) { host.innerHTML = ""; host.appendChild(inner); }
    function card(html) {
      return el("div", { "class": "editorial-card", "style": "background:#fff" }, html);
    }
    function progressBar(done, total) {
      var pct = Math.round((done / total) * 100);
      return '<div style="height:6px;background:#E6EBF0;border-radius:999px;overflow:hidden;margin-bottom:1.25rem;">'
        + '<div style="height:100%;width:' + pct + '%;background:#1D9E75;border-radius:999px;transition:width .25s;"></div></div>'
        + '<p style="font-size:.8rem;color:#64748B;margin:-0.75rem 0 1rem;">' + done + ' / ' + total + '</p>';
    }

    // ---------------------------------------------------------------- INTRO
    function renderIntro() {
      state.phase = "intro";
      var w = el("div");
      var c = card(
        (cfg.heroTag ? '<span class="hero-tag">' + esc(cfg.heroTag) + '</span>' : "")
        + '<h2 class="text-2xl font-bold text-primary-500 mt-3 mb-3">' + esc(cfg.introHeadline || cfg.title) + '</h2>'
        + (cfg.introSub ? '<p class="text-brand-text-muted leading-relaxed mb-5">' + esc(cfg.introSub) + '</p>' : "")
      );
      var btn = el("button", { "class": "btn-primary", type: "button" }, cfg.startLabel || "Mula");
      btn.onclick = function () { state.profile = {}; state.answers = []; state.score = 0; state.byCat = {}; state.i = 0; nextProfileOr(0); };
      c.appendChild(btn);
      w.appendChild(c);
      shell(w);
    }

    // ------------------------------------------------------------- PROFILE
    function nextProfileOr(pi) {
      var profs = cfg.profile || [];
      if (pi < profs.length) return renderProfile(pi);
      return renderQuestion(0);
    }
    function renderProfile(pi) {
      state.phase = "profile";
      var p = cfg.profile[pi];
      var w = el("div");
      var total = (cfg.profile ? cfg.profile.length : 0) + cfg.questions.length;
      var html = progressBar(pi, total)
        + '<h3 class="text-lg font-semibold text-brand-text mb-4">' + esc(p.text) + '</h3>';
      var c = card(html);
      var picked = p.multi ? [] : null;
      p.options.forEach(function (opt) {
        var b = el("button", { type: "button", "class": "quiz-opt" }, esc(opt));
        b.style.cssText = "display:block;width:100%;text-align:left;margin:.4rem 0;padding:.85rem 1rem;border:1.5px solid #D7DEE6;border-radius:12px;background:#fff;cursor:pointer;font-size:.98rem;";
        b.onclick = function () {
          if (p.multi) {
            var idx = picked.indexOf(opt);
            if (idx === -1) { picked.push(opt); b.style.borderColor = "#1D9E75"; b.style.background = "#F0FAF6"; }
            else { picked.splice(idx, 1); b.style.borderColor = "#D7DEE6"; b.style.background = "#fff"; }
          } else {
            state.profile[p.id] = opt;
            nextProfileOr(pi + 1);
          }
        };
        c.appendChild(b);
      });
      if (p.multi) {
        var cont = el("button", { type: "button", "class": "btn-primary", style: "margin-top:1rem" }, "Seterusnya");
        cont.onclick = function () { state.profile[p.id] = picked.slice(); nextProfileOr(pi + 1); };
        c.appendChild(cont);
      }
      w.appendChild(c); shell(w);
    }

    // ------------------------------------------------------------ QUESTION
    function renderQuestion(qi) {
      state.phase = "question";
      state.i = qi;
      if (qi >= cfg.questions.length) return finish();
      var q = resolveQ(cfg.questions[qi]);
      var w = el("div");
      var total = (cfg.profile ? cfg.profile.length : 0) + cfg.questions.length;
      var done = (cfg.profile ? cfg.profile.length : 0) + qi;
      var head = progressBar(done, total);
      if (q.caseCard) {
        head += '<div style="border-left:4px solid #D9A441;background:#FBF7EF;padding:1rem 1.15rem;border-radius:10px;margin-bottom:1rem;">'
          + (q.caseCard.title ? '<p style="font-weight:700;color:#1A3C5E;margin:0 0 .35rem;">' + esc(q.caseCard.title) + '</p>' : "")
          + '<p style="color:#475569;margin:0;font-size:.92rem;line-height:1.55;">' + esc(q.caseCard.body) + '</p></div>';
      }
      head += '<h3 class="text-lg font-semibold text-brand-text mb-4">' + esc(q.text) + '</h3>';
      var c = card(head);
      var options = cfg.mode === "scorecard"
        ? q.options.map(function (o) { return o.text; })
        : q.options;
      options.forEach(function (optText, oi) {
        var b = el("button", { type: "button" }, esc(optText));
        b.style.cssText = "display:block;width:100%;text-align:left;margin:.4rem 0;padding:.85rem 1rem;border:1.5px solid #D7DEE6;border-radius:12px;background:#fff;cursor:pointer;font-size:.98rem;line-height:1.4;";
        b.onclick = function () {
          if (cfg.mode === "scorecard") { scoreAndAdvance(q, oi); }
          else { triviaReveal(q, oi, c); }
        };
        c.appendChild(b);
      });
      w.appendChild(c); shell(w);
    }

    // ------------------------------------------------- SCORECARD scoring
    function scoreAndAdvance(q, oi) {
      var pts = q.options[oi].points || 0;
      state.score += pts;
      if (q.category) state.byCat[q.category] = (state.byCat[q.category] || 0) + pts;
      state.answers.push({ cat: q.category || "", chosen: q.options[oi].text, points: pts });
      renderQuestion(state.i + 1);
    }

    // ------------------------------------------------- TRIVIA reveal
    function triviaReveal(q, oi, c) {
      var correct = oi === q.correct;
      if (correct) state.score += 1;
      state.answers.push({ chosen: q.options[oi], correct: correct });
      // disable all buttons, colour them
      var btns = c.querySelectorAll("button");
      for (var k = 0; k < btns.length; k++) {
        btns[k].disabled = true; btns[k].style.cursor = "default";
        if (k === q.correct) { btns[k].style.borderColor = "#0F6E56"; btns[k].style.background = "#E6F6EF"; }
        else if (k === oi) { btns[k].style.borderColor = "#C0392B"; btns[k].style.background = "#FBEAE7"; }
        btns[k].onclick = null;
      }
      var rev = el("div", null,
        '<p style="font-weight:700;color:' + (correct ? "#0F6E56" : "#C0392B") + ';margin:.9rem 0 .3rem;">'
        + (correct ? (q.correctLabel || "Betul!") : (q.wrongLabel || "Kurang tepat.")) + '</p>'
        + '<p style="color:#475569;margin:0;font-size:.95rem;line-height:1.6;">' + esc(q.reveal) + '</p>');
      c.appendChild(rev);
      if (q.lessonCard) {
        c.appendChild(el("div", { style: "margin-top:.9rem;border-left:4px solid #1D9E75;background:#F0FAF6;padding:.8rem 1rem;border-radius:10px;color:#1A3C5E;font-size:.9rem;line-height:1.5;" }, esc(q.lessonCard)));
      }
      var cont = el("button", { type: "button", "class": "btn-primary", style: "margin-top:1.1rem" },
        state.i + 1 >= cfg.questions.length ? "Lihat keputusan" : "Seterusnya");
      cont.onclick = function () { renderQuestion(state.i + 1); };
      c.appendChild(cont);
    }

    // ---------------------------------------------------------------- END
    function weakestCategory() {
      var min = null, name = null;
      for (var cat in state.byCat) {
        if (!state.byCat.hasOwnProperty(cat)) continue;
        if (min === null || state.byCat[cat] < min) { min = state.byCat[cat]; name = cat; }
      }
      return name;
    }
    function footerNote() {
      return cfg.footer
        ? '<p style="font-size:.8rem;color:#64748B;margin-top:1.5rem;line-height:1.5;">' + esc(cfg.footer) + '</p>'
        : "";
    }
    function shareAndOnward() {
      var html = "";
      if (cfg.share) {
        var txt = (cfg.share.text || "").replace("{score}", state.score);
        var shareUrl = cfg.share.url || (location.origin + location.pathname);
        html += '<a class="btn-secondary" style="margin:.3rem .3rem 0 0;display:inline-block" target="_blank" rel="noopener" href="https://wa.me/?text='
          + encodeURIComponent(txt + " " + shareUrl) + '">Kongsi di WhatsApp</a>';
      }
      (cfg.onward || []).forEach(function (o) {
        html += '<a class="btn-primary" style="margin:.3rem .3rem 0 0;display:inline-block" href="' + esc(o.href) + '">' + esc(o.label) + '</a>';
      });
      return html;
    }

    function finish() {
      state.phase = "result";
      if (cfg.mode === "scorecard") return renderScorecardResult();
      return renderTriviaResult();
    }

    function renderTriviaResult() {
      var t = tierFor(cfg.tiers, state.score);
      var w = el("div");
      var c = card(
        '<p style="font-size:.85rem;color:#64748B;margin:0 0 .25rem;">Skor anda</p>'
        + '<p style="font-size:2.5rem;font-weight:800;color:#1A3C5E;margin:0;">' + state.score + ' / ' + cfg.questions.length + '</p>'
        + '<h2 class="text-xl font-bold text-primary-500 mt-3 mb-2">' + esc(t.name) + '</h2>'
        + '<p class="text-brand-text-muted leading-relaxed">' + esc(t.message) + '</p>'
        + '<div style="margin-top:1.2rem">' + shareAndOnward() + '</div>'
        + footerNote()
      );
      w.appendChild(c); shell(w);
    }

    function renderScorecardResult() {
      var t = tierFor(cfg.tiers, state.score);
      var w = el("div");
      var c = card(
        '<p style="font-size:.85rem;color:#64748B;margin:0 0 .25rem;">Skor Kesediaan anda</p>'
        + '<p style="font-size:2.5rem;font-weight:800;color:#1A3C5E;margin:0;">' + state.score + ' / 100</p>'
        + '<h2 class="text-xl font-bold text-primary-500 mt-3 mb-2">' + esc(t.name) + '</h2>'
        + '<p class="text-brand-text-muted leading-relaxed mb-2">' + esc(t.headline) + '</p>'
      );
      // lead form to unlock breakdown
      var form = el("div", { style: "margin-top:1.25rem;border-top:1px solid #E6EBF0;padding-top:1.25rem;" });
      form.innerHTML =
        '<p class="font-semibold text-brand-text mb-1">Nak lihat 5 perkara yang paling perlu dibaiki?</p>'
        + '<p style="font-size:.85rem;color:#64748B;margin:0 0 .9rem;">Masukkan nama dan WhatsApp. Saya hantar pecahan skor dan langkah seterusnya.</p>'
        + '<input id="tq-name" placeholder="Nama" style="width:100%;padding:.75rem;margin:.3rem 0;border:1.5px solid #D7DEE6;border-radius:10px;font-size:.95rem;">'
        + '<input id="tq-phone" placeholder="No. WhatsApp (cth 012-3456789)" inputmode="tel" style="width:100%;padding:.75rem;margin:.3rem 0;border:1.5px solid #D7DEE6;border-radius:10px;font-size:.95rem;">'
        + '<input id="tq-email" placeholder="E-mel (pilihan)" inputmode="email" style="width:100%;padding:.75rem;margin:.3rem 0;border:1.5px solid #D7DEE6;border-radius:10px;font-size:.95rem;">'
        + '<label style="display:flex;gap:.5rem;align-items:flex-start;margin:.6rem 0;font-size:.82rem;color:#475569;line-height:1.5;">'
        + '<input type="checkbox" id="tq-consent" style="margin-top:.2rem;flex-shrink:0;">'
        + '<span>Saya bersetuju takaful.care menyimpan jawapan dan maklumat saya untuk menghantar keputusan ini dan menghubungi saya melalui WhatsApp atau e-mel tentang perancangan perlindungan. Saya boleh berhenti bila-bila masa dengan membalas STOP. '
        + '<a href="/polisi-privasi/" target="_blank" rel="noopener" style="color:#1D9E75;text-decoration:underline;">Polisi privasi</a>.</span></label>'
        + '<p id="tq-err" style="color:#C0392B;font-size:.82rem;min-height:1rem;margin:.1rem 0;"></p>';
      var sub = el("button", { type: "button", "class": "btn-primary", style: "width:100%" }, "Lihat pecahan skor saya");
      sub.onclick = function () {
        var name = (document.getElementById("tq-name").value || "").trim();
        var phoneRaw = (document.getElementById("tq-phone").value || "").trim();
        var email = (document.getElementById("tq-email").value || "").trim();
        var consent = document.getElementById("tq-consent").checked;
        var err = document.getElementById("tq-err");
        var ph = normalisePhone(phoneRaw);
        if (!name) { err.textContent = "Sila masukkan nama."; return; }
        if (ph.digits.length < 10) { err.textContent = "Sila masukkan nombor WhatsApp yang sah."; return; }
        if (!consent) { err.textContent = "Sila tandakan kotak persetujuan untuk teruskan."; return; }
        err.textContent = "";
        sub.disabled = true; sub.textContent = "Menghantar...";
        var weak = weakestCategory();
        var payload = {
          source: "quiz:" + (cfg.slug || ""),
          quiz: cfg.title || "",
          name: name, phone: ph.e164, email: email,
          score: state.score, tier: t.name, weakest: weak || ""
        };
        for (var cat in state.byCat) { if (state.byCat.hasOwnProperty(cat)) payload["cat_" + cat] = state.byCat[cat]; }
        (state.profile && Object.keys(state.profile).forEach) &&
          Object.keys(state.profile).forEach(function (k) { payload["p_" + k] = [].concat(state.profile[k]).join("|"); });
        if (typeof fbq === "function") { try { fbq("track", "Lead"); } catch (e) {} }
        sendToGHL(payload, function () { revealBreakdown(c, t, weak); });
      };
      form.appendChild(sub);
      c.appendChild(form);
      c.appendChild(el("div", null, footerNote()));
      w.appendChild(c); shell(w);
    }

    function revealBreakdown(c, t, weak) {
      // replace the form area with category bars + feedback
      var maxPerCat = (cfg.maxPerCategory || 20);
      var bars = '<div style="margin-top:1.25rem;border-top:1px solid #E6EBF0;padding-top:1.25rem;">'
        + '<p class="font-semibold text-brand-text mb-3">Pecahan ikut kategori</p>';
      var order = cfg.categoryOrder || Object.keys(state.byCat);
      order.forEach(function (cat) {
        var v = state.byCat[cat] || 0;
        var pct = Math.round((v / maxPerCat) * 100);
        var colour = pct >= 75 ? "#1D9E75" : pct >= 50 ? "#D9A441" : "#C0392B";
        bars += '<div style="margin:.55rem 0;">'
          + '<div style="display:flex;justify-content:space-between;font-size:.85rem;color:#1A3C5E;margin-bottom:.2rem;"><span>' + esc(cat) + '</span><span>' + v + '/' + maxPerCat + '</span></div>'
          + '<div style="height:8px;background:#E6EBF0;border-radius:999px;overflow:hidden;"><div style="height:100%;width:' + pct + '%;background:' + colour + ';border-radius:999px;"></div></div></div>';
      });
      bars += '</div>';
      // feedback for weak categories (<= half)
      var fb = "";
      order.forEach(function (cat) {
        var v = state.byCat[cat] || 0;
        if (v <= (maxPerCat / 2) && cfg.categoryFeedback && cfg.categoryFeedback[cat]) {
          var f = cfg.categoryFeedback[cat];
          fb += '<div style="margin-top:.8rem;border-left:4px solid #D9A441;background:#FBF7EF;padding:.8rem 1rem;border-radius:10px;">'
            + '<p style="font-weight:700;color:#1A3C5E;margin:0 0 .3rem;font-size:.9rem;">' + esc(cat) + '</p>'
            + '<p style="color:#475569;margin:0 0 .4rem;font-size:.9rem;line-height:1.55;">' + esc(f.msg) + '</p>'
            + (f.href ? '<a href="' + esc(f.href) + '" style="color:#1D9E75;font-size:.88rem;font-weight:600;text-decoration:underline;">' + esc(f.linkLabel || "Baca lanjut") + '</a>' : "")
            + '</div>';
        }
      });
      var done = el("div");
      done.innerHTML = bars + fb
        + '<div style="margin-top:1.3rem">' + shareAndOnward() + '</div>'
        + '<p style="margin-top:1rem;color:#0F6E56;font-size:.9rem;">Terima kasih. Saya akan hubungi anda melalui WhatsApp dalam masa 24 jam dengan langkah untuk kategori terlemah anda.</p>';
      // remove the form (last child before footer): rebuild card tail
      c.appendChild(done);
      // hide the input form
      var inputs = c.querySelectorAll("#tq-name,#tq-phone,#tq-email,#tq-consent");
      // find the form wrapper (parent of tq-name) and hide it
      var nameEl = c.querySelector("#tq-name");
      if (nameEl) { var fw = nameEl.parentNode; if (fw) fw.style.display = "none"; }
    }

    renderIntro();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
