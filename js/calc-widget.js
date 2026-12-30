/*
  ==========================================================================
  TAKAFUL.CARE - CALCULATOR WIDGET ENGINE (v1)

  One self-contained engine for every calculator page. No external library,
  no CDN. The result is downloadable as a PNG (drawn on a canvas) and the
  download is gated behind name + phone + email, which are sent to the same
  GHL webhook the site already uses before the file is released.

  A page provides a config via  window.TakafulCalcConfig  and mounts the
  widget into  <div class="takaful-calc"></div>.

  Lead pipeline matches /js/calc-lead-capture.js (GHL webhook, E.164 phone),
  but WITHOUT the redirect, so the download can run after the lead is sent.
  ==========================================================================
*/
(function () {
  "use strict";

  var GHL_WEBHOOK_URL =
    "https://services.leadconnectorhq.com/hooks/xsyaGwI7Qtc8BigBxu9E/webhook-trigger/4712bb69-509c-4313-a11c-09ed5736ad14";
  var MAX_WAIT = 3000;

  // ---- helpers ------------------------------------------------------------
  function el(tag, attrs, html) {
    var n = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (attrs.hasOwnProperty(k)) n.setAttribute(k, attrs[k]); }
    if (html != null) n.innerHTML = html;
    return n;
  }
  function fmtRM(v) {
    var neg = v < 0;
    v = Math.round(Math.abs(v));
    var s = v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return (neg ? "- RM" : "RM") + s;
  }
  function num(id, def) {
    var e = document.getElementById(id);
    if (!e) return def;
    var v = parseFloat(String(e.value).replace(/[^0-9.\-]/g, ""));
    return isNaN(v) ? def : v;
  }
  function val(id) { var e = document.getElementById(id); return e ? e.value : ""; }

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

  // ---- compute ------------------------------------------------------------
  // "needs": income-replacement method, with a separate children's education
  // fund. The per-child figure (~RM108,000) is the publicly reported average
  // parent spend from primary school to a local-university undergraduate
  // degree (New Straits Times, 2017). General (non-child) dependants carry a
  // smaller flat support buffer. Nothing here is tied to any operator or plan.
  var EDU_PER_CHILD = 108000;      // RM, public NST average (rounded)
  var SUPPORT_PER_DEP = 50000;     // RM, general support buffer per other dependant

  function computeNeeds(cfg) {
    var income = num("tc-income", 0);
    var debt = num("tc-debt", 0);
    var children = num("tc-children", 0);
    var deps = num("tc-deps", 0);
    var years = parseInt(val("tc-years"), 10) || 10;
    var khairat = num("tc-khairat", 0);
    var existing = num("tc-existing", 0);

    var incomeRepl = income * 12 * years;
    var eduFund = children * EDU_PER_CHILD;
    var depsFund = deps * SUPPORT_PER_DEP;
    var totalNeeded = incomeRepl + debt + eduFund + depsFund + khairat;
    var gap = Math.max(0, totalNeeded - existing);

    var breakdown = [
      { label: "Gantian pendapatan (" + years + " tahun)", value: incomeRepl },
      { label: "Tanggungan hutang", value: debt }
    ];
    if (eduFund > 0) breakdown.push({ label: "Dana pendidikan anak (" + children + " \u00D7 " + fmtRM(EDU_PER_CHILD) + ")", value: eduFund });
    if (depsFund > 0) breakdown.push({ label: "Dana sokongan tanggungan lain", value: depsFund });
    if (khairat > 0) breakdown.push({ label: "Khairat / perbelanjaan kematian", value: khairat });
    if (existing > 0) breakdown.push({ label: "Tolak: perlindungan sedia ada", value: -existing });

    return {
      primaryLabel: "Nilai Perlindungan / Hibah Diperlukan",
      primaryValue: gap,
      breakdown: breakdown,
      inputsSummary: [
        "Pendapatan bulanan: " + fmtRM(income),
        "Baki hutang: " + fmtRM(debt),
        children > 0 ? "Anak perlu dana pendidikan: " + children : null,
        deps > 0 ? "Tanggungan lain: " + deps : null,
        "Tempoh gantian: " + years + " tahun",
        khairat > 0 ? "Khairat kematian: " + fmtRM(khairat) : null,
        existing > 0 ? "Perlindungan sedia ada: " + fmtRM(existing) : null
      ].filter(Boolean),
      note: "Dana pendidikan anak menggunakan anggaran purata perbelanjaan seorang anak dari sekolah rendah hingga ijazah universiti tempatan (kira-kira RM108,000, dilaporkan media). Nilai keseluruhan ini adalah anggaran keperluan perlindungan yang boleh anda hibahkan kepada waris. Caruman bulanan sebenar bergantung kepada umur, kesihatan, status merokok dan plan pilihan. Tinggalkan maklumat untuk sebut harga tepat.",
      lead: { nilai: Math.max(0, Math.round(gap)) }
    };
  }

  // "premium": family medical-card monthly contribution estimate.
  // Tiers are framed around the two structural price drivers common to every
  // Malaysian medical plan: the hospital Room & Board (R&B) band and the
  // annual limit. A deductible / co-payment option lowers the estimate, the
  // same way a real medical rider prices a shared-cost plan. All figures are
  // generic industry structures, not tied to any operator or plan.
  function computePremium(cfg) {
    var adultAge = num("tc-adultAge", 35);
    var spouseAge = num("tc-spouseAge", 0);
    var children = num("tc-children", 0);
    var smoker = val("tc-smoker") || "non-smoker";
    var tier = val("tc-tier") || "standard";
    var deductible = val("tc-deductible") || "none";

    var base = tier === "basic" ? 160 : tier === "premium" ? 400 : 250;
    var childUnit = tier === "basic" ? 100 : tier === "premium" ? 220 : 150;
    function ageF(a) { return 1 + Math.max(0, (a - 25) * 0.04); }
    // deductible / co-payment: higher shared cost = lower contribution
    var dedF = deductible === "high" ? 0.55 : deductible === "moderate" ? 0.75 : 1;

    var adult = base * ageF(adultAge) * (smoker === "smoker" ? 1.5 : 1);
    var spouse = spouseAge > 0 ? base * ageF(spouseAge) : 0;
    var child = children * childUnit;
    var gross = adult + spouse + child;
    var monthly = gross * dedF;

    var breakdown = [
      { label: "Anggaran setahun", value: monthly * 12 },
      { label: "Untuk ketua keluarga", value: adult * dedF }
    ];
    if (spouse > 0) breakdown.push({ label: "Untuk pasangan", value: spouse * dedF });
    breakdown.push({ label: "Untuk anak (semua)", value: child * dedF });
    if (dedF < 1) breakdown.push({ label: "Penjimatan deductible / co-pay", value: -(gross - monthly) });

    var tierLabel = tier === "basic" ? "Asas (bilik rendah, had tahunan rendah)" : tier === "premium" ? "Premium (bilik tinggi, tanpa had tahunan)" : "Standard (bilik sederhana, had tahunan tinggi)";
    var dedLabel = deductible === "high" ? "Deductible tinggi (kongsi kos besar)" : deductible === "moderate" ? "Deductible sederhana" : "Tiada deductible";
    return {
      primaryLabel: "Anggaran Caruman Sebulan (Keluarga)",
      primaryValue: monthly,
      breakdown: breakdown,
      inputsSummary: [
        "Umur ketua keluarga: " + adultAge,
        spouseAge > 0 ? "Umur pasangan: " + spouseAge : "Tiada pasangan",
        "Bilangan anak: " + children,
        "Status merokok: " + (smoker === "smoker" ? "Merokok" : "Tidak merokok"),
        "Tahap plan: " + tierLabel,
        "Deductible / co-pay: " + dedLabel
      ],
      note: "Bilik & makan (Room & Board) dan had tahunan adalah dua faktor utama yang menentukan harga mana-mana plan perubatan. Memilih deductible atau co-payment menurunkan caruman kerana anda berkongsi sebahagian kos. Anggaran ini panduan sahaja; caruman sebenar bergantung kepada hasil underwriting penuh oleh syarikat takaful berkenaan.",
      lead: { nilai: Math.round(monthly) }
    };
  }

  // ---- canvas result image -----------------------------------------------
  function drawResult(cfg, r) {
    var W = 1080, P = 72, c = document.createElement("canvas");
    // measure to size height
    var rows = r.breakdown.length, inputs = r.inputsSummary.length;
    var H = 800 + rows * 56 + inputs * 40;
    c.width = W; c.height = H;
    var x = c.getContext("2d");
    // bg
    x.fillStyle = "#F5F5F3"; x.fillRect(0, 0, W, H);
    // header band
    x.fillStyle = "#1A3C5E"; x.fillRect(0, 0, W, 210);
    x.fillStyle = "#FFFFFF";
    x.font = "700 46px Arial, sans-serif"; x.fillText("Takaful.care", P, 90);
    x.font = "400 30px Arial, sans-serif"; x.fillStyle = "#CFE0EC";
    x.fillText(cfg.canvasTitle, P, 150);
    var now = new Date();
    x.font = "400 24px Arial, sans-serif"; x.fillStyle = "#9DBBD0";
    x.fillText(now.getDate() + "/" + (now.getMonth() + 1) + "/" + now.getFullYear(), P, 188);

    var y = 210 + 70;
    // primary card
    x.fillStyle = "#FFFFFF"; roundRect(x, P, y, W - 2 * P, 150, 18); x.fill();
    x.fillStyle = "#6B7280"; x.font = "600 26px Arial, sans-serif";
    x.fillText(r.primaryLabel, P + 36, y + 52);
    x.fillStyle = cfg.accent; x.font = "800 64px Arial, sans-serif";
    x.fillText(fmtRM(r.primaryValue), P + 36, y + 120);
    y += 150 + 50;

    // breakdown
    x.fillStyle = "#1A3C5E"; x.font = "700 28px Arial, sans-serif";
    x.fillText("Pecahan", P, y); y += 42;
    x.font = "400 26px Arial, sans-serif";
    r.breakdown.forEach(function (b) {
      x.fillStyle = "#4B5563"; x.fillText(b.label, P, y);
      x.fillStyle = "#1A3C5E"; x.textAlign = "right";
      x.fillText(fmtRM(b.value), W - P, y); x.textAlign = "left";
      y += 56;
    });
    y += 20;

    // inputs summary
    x.fillStyle = "#1A3C5E"; x.font = "700 24px Arial, sans-serif";
    x.fillText("Maklumat yang anda masukkan", P, y); y += 38;
    x.fillStyle = "#6B7280"; x.font = "400 23px Arial, sans-serif";
    r.inputsSummary.forEach(function (s) { x.fillText("- " + s, P, y); y += 40; });
    y += 24;

    // footer contact
    x.fillStyle = "#0F6E56"; roundRect(x, P, y, W - 2 * P, 150, 18); x.fill();
    x.fillStyle = "#FFFFFF"; x.font = "700 28px Arial, sans-serif";
    x.fillText("Alpian Ali, Ejen Takaful Bertauliah", P + 36, y + 50);
    x.font = "400 24px Arial, sans-serif"; x.fillStyle = "#D6F0E6";
    x.fillText("WhatsApp 012-6047907  |  alpian@takaful.care", P + 36, y + 92);
    x.fillText("takaful.care - Sungai Petani, Kedah", P + 36, y + 128);
    return c;
  }
  function roundRect(x, X, Y, w, h, r) {
    x.beginPath();
    x.moveTo(X + r, Y); x.arcTo(X + w, Y, X + w, Y + h, r);
    x.arcTo(X + w, Y + h, X, Y + h, r); x.arcTo(X, Y + h, X, Y, r);
    x.arcTo(X, Y, X + w, Y, r); x.closePath();
  }

  // ---- render UI ----------------------------------------------------------
  function render(mount, cfg) {
    var inputHtml = cfg.inputs.map(function (f) {
      var inner;
      if (f.kind === "select") {
        inner = '<select id="' + f.id + '" class="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 bg-white">' +
          f.options.map(function (o) {
            return '<option value="' + o.value + '"' + (String(o.value) === String(f.default) ? " selected" : "") + ">" + o.label + "</option>";
          }).join("") + "</select>";
      } else {
        var pre = f.prefix ? '<span class="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 font-semibold text-sm">' + f.prefix + "</span>" : "";
        inner = '<div class="relative">' + pre + '<input id="' + f.id + '" type="number" value="' + f.default +
          '" min="' + (f.min != null ? f.min : 0) + '" max="' + (f.max != null ? f.max : 99999999) + '" step="' + (f.step || 1) +
          '" class="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary-500' + (f.prefix ? " pl-8" : "") + '"/></div>';
      }
      return '<div><label class="block text-sm font-semibold text-gray-700 mb-1">' + f.label + "</label>" +
        (f.help ? '<p class="text-xs text-gray-500 mb-2">' + f.help + "</p>" : "") + inner + "</div>";
    }).join("");

    mount.innerHTML =
      '<div class="bg-white border border-gray-200 rounded-xl p-6 md:p-8"><div class="space-y-5">' + inputHtml + "</div>" +
      '<button id="tc-calc" type="button" class="w-full mt-6 py-3 px-6 text-white font-semibold rounded-lg hover:opacity-90 transition-opacity text-sm" style="background-color:#1D9E75;">Kira Sekarang</button></div>' +

      '<div id="tc-result" class="mt-6" style="display:none;">' +
        '<div class="rounded-xl p-6 md:p-8" style="background:' + cfg.accentLight + ';border:1px solid ' + cfg.accent + '33;">' +
          '<p class="text-sm font-semibold" style="color:#6B7280;" id="tc-plabel"></p>' +
          '<p class="text-3xl md:text-4xl font-extrabold mt-1" id="tc-pvalue" style="color:' + cfg.accent + ';"></p>' +
          '<div id="tc-breakdown" class="mt-5 space-y-2 text-sm"></div>' +
          '<p id="tc-note" class="text-xs text-gray-500 mt-5 leading-relaxed"></p>' +
          '<div class="mt-6 flex flex-col sm:flex-row gap-3">' +
            '<button id="tc-download" type="button" class="flex-1 py-3 px-5 text-white font-semibold rounded-lg hover:opacity-90 transition-opacity text-sm" style="background-color:#1A3C5E;">Muat turun keputusan (imej)</button>' +
            '<a href="/hubungi-kami/" class="flex-1 text-center py-3 px-5 font-semibold rounded-lg text-sm border-2 transition-colors" style="border-color:#1D9E75;color:#0F6E56;">Bincang dengan Alpian</a>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div id="tc-gate" class="mt-4 bg-gray-50 border border-gray-200 rounded-xl p-6" style="display:none;">' +
        '<h4 class="text-base font-bold text-gray-900 mb-1">Muat turun keputusan anda</h4>' +
        '<p class="text-sm text-gray-600 mb-4">Masukkan nama, nombor telefon dan e-mel. Keputusan akan dimuat turun sebagai imej dan saya boleh susulkan dengan sebut harga tepat.</p>' +
        '<div class="space-y-3">' +
          '<input id="tc-name" type="text" placeholder="Nama Anda" class="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"/>' +
          '<input id="tc-phone" type="tel" placeholder="No. Telefon (cth: 012-3456789)" class="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"/>' +
          '<input id="tc-email" type="email" placeholder="E-mel (cth: nama@gmail.com)" class="w-full px-4 py-2.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary-500"/>' +
          '<p id="tc-err" class="text-xs text-red-600" style="display:none;"></p>' +
          '<button id="tc-submit" type="button" class="w-full py-2.5 px-4 rounded-lg font-semibold text-sm text-white transition-opacity hover:opacity-90" style="background-color:#1D9E75;">Muat turun sekarang</button>' +
          '<p class="text-xs text-gray-400 leading-relaxed">Dengan menghantar, anda bersetuju dihubungi oleh Alpian Ali berkenaan perlindungan takaful. Maklumat anda tidak dikongsi dengan pihak ketiga.</p>' +
        '</div>' +
      '</div>' +

      '<div id="tc-done" class="mt-4 bg-green-50 border border-green-200 rounded-xl p-6 text-center" style="display:none;">' +
        '<p class="text-base font-bold text-green-800 mb-1">Terima kasih! Keputusan anda sedang dimuat turun.</p>' +
        '<p class="text-sm text-green-700">Saya akan hubungi anda tidak lama lagi dengan sebut harga tepat. Mahu terus berbual? <a href="/hubungi-kami/" class="underline font-semibold">WhatsApp Alpian</a>.</p>' +
      "</div>";

    var compute = cfg.type === "premium" ? computePremium : computeNeeds;
    var last = null;

    function showResult() {
      last = compute(cfg);
      document.getElementById("tc-plabel").textContent = last.primaryLabel;
      document.getElementById("tc-pvalue").textContent = fmtRM(last.primaryValue);
      document.getElementById("tc-breakdown").innerHTML = last.breakdown.map(function (b) {
        return '<div class="flex justify-between"><span class="text-gray-600">' + b.label + '</span><span class="font-semibold" style="color:#1A3C5E;">' + fmtRM(b.value) + "</span></div>";
      }).join("");
      document.getElementById("tc-note").textContent = last.note;
      document.getElementById("tc-result").style.display = "block";
      document.getElementById("tc-done").style.display = "none";
      document.getElementById("tc-result").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    document.getElementById("tc-calc").addEventListener("click", showResult);

    document.getElementById("tc-download").addEventListener("click", function () {
      var g = document.getElementById("tc-gate");
      g.style.display = "block";
      g.scrollIntoView({ behavior: "smooth", block: "nearest" });
      var n = document.getElementById("tc-name"); if (n) n.focus();
    });

    document.getElementById("tc-submit").addEventListener("click", function () {
      var name = (val("tc-name") || "").trim();
      var phone = (val("tc-phone") || "").trim();
      var email = (val("tc-email") || "").trim();
      var err = document.getElementById("tc-err");
      function fail(m) { err.textContent = m; err.style.display = "block"; }
      if (!name) return fail("Sila masukkan nama anda.");
      if (!phone || phone.replace(/\D/g, "").length < 9) return fail("Sila masukkan nombor telefon yang sah.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("Sila masukkan e-mel yang sah.");
      err.style.display = "none";

      if (!last) last = compute(cfg);
      var btn = document.getElementById("tc-submit");
      btn.disabled = true; btn.textContent = "Sebentar...";

      var fon = normalisePhone(phone);
      var qp = new URLSearchParams(window.location.search);
      var payload = {
        nama: name, telefon: fon.e164, emel: email, email: email,
        source: cfg.offer, offer: cfg.offer, kalkulator: cfg.offer,
        nilai: last.lead.nilai,
        wa_link: "https://wa.me/" + fon.digits, page_url: window.location.href,
        utm_source: qp.get("utm_source") || "", utm_medium: qp.get("utm_medium") || "",
        utm_campaign: qp.get("utm_campaign") || "", fbclid: qp.get("fbclid") || ""
      };
      if (typeof fbq === "function") { try { fbq("track", "Lead"); } catch (e) {} }

      sendToGHL(payload, function () {
        try {
          var canvas = drawResult(cfg, last);
          canvas.toBlob(function (blob) {
            var url = URL.createObjectURL(blob);
            var a = document.createElement("a");
            a.href = url; a.download = "keputusan-" + cfg.offer + ".png";
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
          }, "image/png");
        } catch (e) {}
        document.getElementById("tc-gate").style.display = "none";
        document.getElementById("tc-done").style.display = "block";
        document.getElementById("tc-done").scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    });
  }

  function init() {
    var cfg = window.TakafulCalcConfig;
    var mount = document.querySelector(".takaful-calc");
    if (!cfg || !mount) return;
    try { render(mount, cfg); } catch (e) { if (window.console) console.error("[takaful-calc]", e); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
