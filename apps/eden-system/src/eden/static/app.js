// EDEN SYSTEM: camera view with floating comments, map, photo recognition, comments. Text goes in via textContent.
(function () {
  "use strict";
  const csrf = document.body.dataset.csrf;
  const cfg = JSON.parse(document.getElementById("cfg").textContent);
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const FOV = 60; // degrees shown across the camera view
  const ZOOM = 15; // map zoom when moving to a place (wide enough to see the neighbourhood)
  const SCENE_RADIUS = 300; // show a sample place's photo when you are this close to it

  let user = cfg.users[0].id;
  let here = { lat: cfg.center[0], lon: cfg.center[1] };
  let heading = 0;
  let visibility = "private";
  let recognition = null; // { token, label, matched }
  let nearby = [];

  // ---- map --------------------------------------------------------------------------------
  const map = L.map("map").setView([here.lat, here.lon], ZOOM);
  L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>',
  }).addTo(map);
  const me = L.marker([here.lat, here.lon], { icon: L.divIcon({ className: "", html: '<div class="me"></div>', iconSize: [16, 16] }), title: "今いる場所" }).addTo(map);
  const writeCircle = L.circle([here.lat, here.lon], { radius: cfg.writeRadius, color: "#a78bfa", weight: 2, fillOpacity: 0.12 }).addTo(map);
  const camCircle = L.circle([here.lat, here.lon], { radius: cfg.cameraRadius, color: "#8f9bb3", weight: 1, dashArray: "4 4", fill: false }).addTo(map);
  const commentLayer = L.layerGroup().addTo(map);
  map.on("click", (e) => setHere(e.latlng.lat, e.latlng.lng, "地図で指定した地点"));

  // ---- drawer menu (left): open on wide screens, closed on phones; the choice is remembered ---------------
  const narrow = window.matchMedia("(max-width: 900px)");
  const saved = () => { try { return localStorage.getItem("eden.menu"); } catch (_) { return null; } };
  function setMenu(open, remember) {
    document.body.classList.toggle("menu-open", open);
    $("menu-toggle").setAttribute("aria-expanded", open ? "true" : "false");
    $("menu-toggle").setAttribute("aria-label", open ? "メニューを閉じる" : "メニューを開く");
    $("scrim").hidden = !(open && narrow.matches);
    if (remember && !narrow.matches) { try { localStorage.setItem("eden.menu", open ? "open" : "closed"); } catch (_) { /* private mode */ } }
    setTimeout(() => map.invalidateSize(), 240); // the map's width changes when the drawer moves
  }
  setMenu(narrow.matches ? false : saved() !== "closed", false);
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.remove("preload"))); // no slide on page load
  $("menu-toggle").addEventListener("click", () => setMenu(!document.body.classList.contains("menu-open"), true));
  $("scrim").addEventListener("click", () => setMenu(false, false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && narrow.matches && document.body.classList.contains("menu-open")) { setMenu(false, false); $("menu-toggle").focus(); } });
  narrow.addEventListener("change", () => setMenu(!narrow.matches && saved() !== "closed", false));
  const closeOnPhone = () => { if (narrow.matches) setMenu(false, false); };

  function setHere(lat, lon, label) {
    here = { lat, lon };
    me.setLatLng([lat, lon]); writeCircle.setLatLng([lat, lon]); camCircle.setLatLng([lat, lon]);
    $("here").textContent = label + "（" + lat.toFixed(5) + ", " + lon.toFixed(5) + "）";
    recognition = null; aiTag = null; showTarget(); $("recog").hidden = true;
    showScene();
    refresh();
  }

  // ---- sample scene: the bundled photo of a sample place, behind the comment bubbles ---------------
  let scene = null; // the sample place we are at, if any
  function distM(a, b, c, d) {
    const r = 6371000, p1 = a * Math.PI / 180, p2 = c * Math.PI / 180, dp = p2 - p1, dl = (d - b) * Math.PI / 180;
    return 2 * r * Math.asin(Math.sqrt(Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2));
  }
  function showScene() {
    scene = (cfg.samples || []).find((p) => distM(here.lat, here.lon, p.lat, p.lon) <= SCENE_RADIUS) || null;
    const img = $("scene"), credit = $("scene-credit");
    $("snap-sample").hidden = !scene;
    if (!scene) { img.hidden = true; credit.hidden = true; img.removeAttribute("src"); syncEmpty(); return; }
    img.src = "/static/samples/" + scene.photo.file; img.alt = scene.name + "のサンプル写真";
    const a = el("a", null, "Wikimedia Commons"); a.href = scene.photo.source; a.target = "_blank"; a.rel = "noopener noreferrer";
    credit.replaceChildren(document.createTextNode("サンプル写真：" + scene.name + "／" + scene.photo.author + "（" + scene.photo.license + "）・"), a);
    img.hidden = !!camStream; credit.hidden = !!camStream; syncEmpty();
  }
  function syncEmpty() { $("camera-empty").hidden = !!camStream || !$("scene").hidden || !$("still").hidden; }

  // ---- users ------------------------------------------------------------------------------
  const nameOf = Object.fromEntries(cfg.users.map((u) => [u.id, u.name]));
  cfg.users.forEach((u) => {
    const b = el("button", "u" + (u.id === user ? " on" : ""), u.name); b.type = "button"; b.dataset.user = u.id;
    b.setAttribute("role", "radio"); b.setAttribute("aria-checked", u.id === user ? "true" : "false");
    b.addEventListener("click", () => {
      user = u.id;
      document.querySelectorAll(".u").forEach((x) => { const on = x.dataset.user === user; x.classList.toggle("on", on); x.setAttribute("aria-checked", on ? "true" : "false"); });
      showFriends(); recognition = null; showTarget(); $("recog").hidden = true; refresh();
    });
    $("users").append(b);
  });
  function showFriends() {
    const u = cfg.users.find((x) => x.id === user);
    $("now-user").textContent = "利用者：" + u.name;
    $("friends").textContent = u.friends.length ? "友達：" + u.friends.map((f) => nameOf[f]).join("、") + "（プライベートのコメントを見られます）" : "友達はいません（自分のプライベートと、パブリックだけが見えます）";
  }

  // ---- comments: fetch, map, list, camera tags ------------------------------------------------
  function refresh() {
    const q = "user=" + encodeURIComponent(user) + "&lat=" + here.lat + "&lon=" + here.lon + "&radius=" + cfg.cameraRadius;
    fetch("/api/comments?" + q).then((r) => r.json()).then((list) => {
      nearby = Array.isArray(list) ? list : [];
      drawMap(); drawList(); drawTags();
      $("count").textContent = nearby.length ? nearby.length + "件" : "";
    });
  }
  function drawMap() {
    commentLayer.clearLayers();
    nearby.forEach((c) => {
      const tip = el("span", null, (c.visibility === "private" ? "🔒 " : "") + c.author_name + "：" + c.text);
      L.circleMarker([c.lat, c.lon], { radius: 7, color: "#0b0f17", weight: 2, fillColor: c.visibility === "private" ? "#4ade80" : "#60a5fa", fillOpacity: 0.95 })
        .bindTooltip(tip, { direction: "top" }).addTo(commentLayer);
    });
  }
  function drawList() {
    const ul = $("list"); ul.replaceChildren();
    if (!nearby.length) { ul.append(el("li", "empty", "見えるコメントはありません。")); return; }
    nearby.forEach((c) => {
      const li = el("li", c.visibility);
      li.append(el("span", "badge", c.visibility === "private" ? "🔒 プライベート" : "パブリック"), el("span", "text", c.text));
      const meta = c.author_name + "・約" + c.distance_m + "m" + (c.anchor_label ? "・対象：" + c.anchor_label : "") +
        (c.expires_at ? "・あと" + Math.max(0, Math.round((c.expires_at - Date.now() / 1000) / 3600)) + "時間" : "");
      li.append(el("span", "meta", meta));
      if (c.author === user) {
        const del = el("button", "del", "削除"); del.type = "button";
        del.addEventListener("click", () => {
          if (!confirm("このコメントを削除しますか？（元に戻せません）")) return;
          del.disabled = true;
          post("/api/comments/" + c.id + "/delete", { user }).then(({ ok, body }) => {
            if (!ok) { del.disabled = false; return say(body.error || "削除できませんでした。", true); }
            say("コメントを削除しました。"); refresh();
          }).catch(() => { del.disabled = false; say("サーバーに接続できませんでした。", true); });
        });
        li.append(del);
      }
      ul.append(li);
    });
  }
  let aiTag = null; // the AI's recognition, shown as its own bubble on the photo
  function drawTags() {
    const box = $("tags"); box.replaceChildren();
    const placed = aiTag ? [[50, 46]] : [];
    if (aiTag) {
      const t = el("div", "tag ai");
      t.append(el("span", "badge", "AI"), el("span", "t", aiTag.label), el("span", "m", aiTag.note));
      t.style.left = "50%"; t.style.top = "46%";
      box.append(t);
    }
    nearby.forEach((c) => {
      let rel = ((c.bearing - heading + 540) % 360) - 180; // -180..180, 0 = straight ahead
      if (c.distance_m < 8) rel = 0; // right here: show in front
      if (Math.abs(rel) > FOV / 2) return;
      const tag = el("div", "tag " + c.visibility);
      tag.append(el("span", "t", (c.visibility === "private" ? "🔒 " : "") + c.text), el("span", "m", c.author_name + "・" + c.distance_m + "m" + (c.anchor_label ? "・" + c.anchor_label : "")));
      const left = 50 + (rel / FOV) * 100;
      let top = Math.min(78, 18 + (c.distance_m / cfg.cameraRadius) * 55);
      while (placed.some(([l, t]) => Math.abs(l - left) < 30 && Math.abs(t - top) < 22) && top < 84) top += 23; // don't stack bubbles
      placed.push([left, top]);
      tag.style.left = left + "%";
      tag.style.top = top + "%";
      box.append(tag);
    });
  }

  // ---- camera and heading -----------------------------------------------------------------------
  $("heading").addEventListener("input", (e) => { heading = +e.target.value; $("heading-v").textContent = heading + "°"; drawTags(); });
  // Camera on/off switch. Off stops the stream (the camera light goes out) and shows the sample photo again, if any.
  let camStream = null;
  function setCamSwitch(on, busy) {
    const sw = $("cam-start");
    sw.setAttribute("aria-checked", on ? "true" : "false"); sw.classList.toggle("busy", !!busy); sw.disabled = !!busy;
    sw.querySelector(".sw-state").textContent = busy ? "起動中…" : (on ? "オン" : "オフ");
  }
  function cameraOff() {
    if (camStream) camStream.getTracks().forEach((t) => t.stop());
    camStream = null; $("video").srcObject = null; $("video").hidden = true; setCamSwitch(false); showScene();
  }
  $("cam-start").addEventListener("click", () => {
    if (camStream) return cameraOff();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return say("この端末ではカメラを使えません。", true);
    setCamSwitch(false, true);
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false }).then((stream) => {
      camStream = stream; $("video").srcObject = stream; $("video").hidden = false; setCamSwitch(true); showScene();
    }).catch(() => { setCamSwitch(false); say("カメラを起動できませんでした。写真を選んで認識することもできます。", true); });
  });
  $("compass").addEventListener("click", () => {
    const start = () => window.addEventListener("deviceorientation", (e) => {
      const h = e.webkitCompassHeading != null ? e.webkitCompassHeading : (e.alpha != null ? 360 - e.alpha : null);
      if (h == null) return;
      heading = Math.round(h) % 360; $("heading").value = heading; $("heading-v").textContent = heading + "°"; drawTags();
    });
    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      DeviceOrientationEvent.requestPermission().then((s) => (s === "granted" ? start() : say("方位センサーを使えませんでした。", true)));
    } else { start(); }
  });
  // Device location: used on start-up (unless the URL names a place) and by the button.
  function locate(onFail) {
    if (!navigator.geolocation) return onFail("この端末では位置情報を使えません。");
    navigator.geolocation.getCurrentPosition((p) => { map.setView([p.coords.latitude, p.coords.longitude], ZOOM); setHere(p.coords.latitude, p.coords.longitude, "現在地"); },
      () => onFail("現在地を取得できませんでした（位置情報の許可を確認してください）。"), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  }
  $("locate").addEventListener("click", () => locate((msg) => say(msg + "地図をクリックするか、場所を検索してください。", true)));

  // ---- place search and samples ------------------------------------------------------------------
  function goTo(lat, lon, label) { map.setView([lat, lon], ZOOM); setHere(lat, lon, label); closeOnPhone(); }
  const SRC = { sample: "サンプル", anchor: "登録済みの対象", gsi: "地名・住所" };
  $("search").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("q").value.trim(); const ul = $("results");
    if (!q) return;
    ul.hidden = false; ul.replaceChildren(el("li", "note", "検索しています…"));
    fetch("/api/search?q=" + encodeURIComponent(q)).then((r) => r.json()).then((body) => {
      ul.replaceChildren();
      if (body.error) { ul.append(el("li", "note", body.error)); return; }
      if (body.note) ul.append(el("li", "note", body.note));
      if (!body.results.length) ul.append(el("li", "note", "見つかりませんでした。別の言葉で試してください。"));
      body.results.forEach((r) => {
        const b = el("button", null, r.title); b.type = "button"; b.append(el("span", "src", SRC[r.source] || ""));
        b.addEventListener("click", () => { ul.hidden = true; goTo(r.lat, r.lon, r.title); });
        const li = el("li"); li.append(b); ul.append(li);
      });
    }).catch(() => { ul.replaceChildren(el("li", "note", "サーバーに接続できませんでした。")); });
  });
  (cfg.samples || []).forEach((p) => {
    const b = el("button", "sample", p.name); b.type = "button";
    b.addEventListener("click", () => goTo(p.lat, p.lon, p.name));
    $("samples").append(b);
  });

  // ---- recognition ----------------------------------------------------------------------------------
  function post(url, body, isForm) {
    const headers = { "X-CSRF-Token": csrf }; if (!isForm) headers["Content-Type"] = "application/json";
    return fetch(url, { method: "POST", headers, body: isForm ? body : JSON.stringify(body) }).then((r) =>
      r.json().then((j) => ({ ok: r.ok, body: j }), () => ({ ok: false, body: { error: "サーバーがエラーを返しました（HTTP " + r.status + "）。" } })));
  }
  // Shrink photos in the browser before upload: phone photos are often over 10 MB, and the server
  // only keeps a 1024 px version anyway. If the browser cannot decode the file, send it as is.
  const UPLOAD_SIDE = 1600;
  function shrink(blob) {
    if (typeof createImageBitmap !== "function") return Promise.resolve(blob);
    return createImageBitmap(blob).then((bmp) => {
      const scale = Math.min(1, UPLOAD_SIDE / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas"); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise((res) => c.toBlob((b) => res(b || blob), "image/jpeg", 0.88));
    }).catch(() => blob);
  }
  function showStill(blob) {
    const img = $("still");
    if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
    img.dataset.url = URL.createObjectURL(blob); img.src = img.dataset.url;
    img.hidden = false; $("still-close").hidden = false; $("camera-empty").hidden = true;
  }
  $("still-close").addEventListener("click", () => {
    $("still").hidden = true; $("still-close").hidden = true; aiTag = null; drawTags(); syncEmpty();
  });
  function recognize(original) {
    showStill(original);
    const box0 = $("recog"); box0.hidden = false; box0.className = "recog"; box0.textContent = "写真を準備しています…";
    shrink(original).then((blob) => send(blob));
  }
  function send(blob, sampleId) {
    const fd = new FormData();
    fd.append("user", user); fd.append("lat", here.lat); fd.append("lon", here.lon);
    if (sampleId) fd.append("sample", sampleId); else fd.append("photo", blob, "photo.jpg");
    if (cfg.external) fd.append("consent", $("consent").checked ? "yes" : "no");
    const box = $("recog"); box.hidden = false; box.className = "recog"; box.textContent = "AIが写真の対象を見分けています…";
    post("/api/recognize", fd, true).then(({ ok, body }) => {
      box.replaceChildren();
      if (!ok) { box.className = "recog err"; box.textContent = body.error || "認識できませんでした。"; return; }
      if (body.person) { box.className = "recog err"; box.textContent = body.message; recognition = null; aiTag = null; drawTags(); showTarget(); return; }
      recognition = { token: body.token, label: body.label, matched: body.matched };
      aiTag = { label: body.matched ? body.matched.label : body.label,
                note: body.matched ? "登録済みの対象・コメント" + body.comments.length + "件" : "まだコメントのない対象です" };
      drawTags();
      box.append(el("p", "label", "見分けた対象：" + body.label), el("p", "sub", body.description));
      if (body.matched) {
        box.append(el("p", "hit", "この対象は登録済みです（" + body.matched.label + "）。結び付いたコメント：" + body.comments.length + "件"));
        const ul = el("ul", "list"); body.comments.forEach((c) => { const li = el("li", c.visibility); li.append(el("span", "text", c.text), el("span", "meta", c.author_name)); ul.append(li); });
        box.append(ul);
      } else {
        box.append(el("p", "sub", "まだコメントのない対象です。最初のコメントを残せます。"));
      }
      showTarget();
    }).catch(() => { box.className = "recog err"; box.textContent = "サーバーに接続できませんでした。"; });
  }
  $("snap").addEventListener("click", () => {
    const v = $("video");
    if (!v.srcObject || !v.videoWidth) { $("file").click(); return; }
    const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0); c.toBlob((b) => recognize(b), "image/jpeg", 0.9);
  });
  $("snap-sample").addEventListener("click", () => {
    if (!scene) return;
    if (camStream) cameraOff(); // show the sample photo the AI is looking at
    $("still").hidden = true; $("still-close").hidden = true; syncEmpty();
    send(null, scene.id); closeOnPhone();
  });
  $("file").addEventListener("change", (e) => { if (e.target.files[0]) recognize(e.target.files[0]); e.target.value = ""; });

  // ---- posting --------------------------------------------------------------------------------------
  function showTarget() {
    $("target").textContent = recognition ? "対象：" + (recognition.matched ? recognition.matched.label : recognition.label) + "（写真で見分けた対象に結び付けます）" : "対象：今いる場所（写真で見分けると、その対象に結び付きます）";
  }
  document.querySelectorAll(".v").forEach((b) => b.addEventListener("click", () => {
    visibility = b.dataset.vis;
    document.querySelectorAll(".v").forEach((x) => { const on = x === b; x.classList.toggle("on", on); x.setAttribute("aria-checked", on ? "true" : "false"); });
  }));
  function say(text, err) { const m = $("post-msg"); m.textContent = text; m.classList.toggle("err", !!err); }
  $("post").addEventListener("click", () => {
    const text = $("text").value.trim();
    if (!text) return say("コメントを入力してください。", true);
    $("post").disabled = true; say(visibility === "public" ? "内容を確認しています…" : "残しています…");
    const body = { user, lat: here.lat, lon: here.lon, text, visibility };
    if (recognition) body.token = recognition.token;
    post("/api/comments", body).then(({ ok, body: res }) => {
      if (!ok) return say(res.error || "残せませんでした。", true);
      $("text").value = ""; say(visibility === "private" ? "残しました（友達だけに見え、24時間で消えます）。" : "残しました（誰でも見られます）。");
      refresh();
    }).catch(() => say("サーバーに接続できませんでした。", true)).finally(() => { $("post").disabled = false; });
  });

  // ---- deep link for demos: ?user=..&lat=..&lon=..&heading=.. ------------------------------------------------
  const q = new URLSearchParams(location.search);
  if (q.get("user") && nameOf[q.get("user")]) document.querySelector('.u[data-user="' + q.get("user") + '"]').click();
  if (q.has("heading")) { heading = (+q.get("heading") || 0) % 360; $("heading").value = heading; $("heading-v").textContent = heading + "°"; }
  showFriends(); showTarget();
  const lat = parseFloat(q.get("lat")), lon = parseFloat(q.get("lon"));
  if (isFinite(lat) && isFinite(lon)) { map.setView([lat, lon], ZOOM); setHere(lat, lon, "指定した地点"); }
  else {
    refresh();
    locate((msg) => { $("here").textContent = msg + "仮に東京駅にいることにしています。"; });
  }
})();
