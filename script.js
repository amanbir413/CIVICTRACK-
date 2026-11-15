const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
const tr = value => window.civicI18n?.translate(value) || value;
const PRIORITY_LABELS = { critical: "Critical", high: "High", normal: "Normal", low: "Low" };
const PRIORITY_SOURCE_LABELS = { ai: "AI suggested", rules: "Rule-based fallback", officer: "Officer set" };
const priorityLabel = level => tr(PRIORITY_LABELS[level] || "Normal");
const prioritySourceLabel = source => tr(PRIORITY_SOURCE_LABELS[source] || "Rule-based fallback");
function reportReviewPopup(approved, message) {
    const dialog = $("#contentReviewDialog"), result = $("#contentReviewResult");
    result.className = "content-review-result " + (approved ? "approved" : "needs-changes");
    $("#contentReviewTitle").textContent = approved ? "Report approved" : "Please revise your report";
    $("#contentReviewMessage").textContent = message;
    $("#contentReviewClose").textContent = approved ? "Continue" : "Review report";
    if (!dialog.open) dialog.showModal();
    return new Promise(resolve => { $("#contentReviewClose").onclick = () => { dialog.close(); resolve(); }; });
}
function priorityEventMarkup(note) {
    const value = String(note || "");
    let match = value.match(/^Priority recommendation \((ai|rules|officer)\): (critical|high|normal|low)\.\s*([\s\S]*)$/);
    if (match) return `<span>${esc(tr("Suggested priority"))}</span>: <span>${esc(priorityLabel(match[2]))}</span> · <span>${esc(prioritySourceLabel(match[1]))}</span>. ${esc(match[3])}`;
    match = value.match(/^Officer changed priority from (critical|high|normal|low) to (critical|high|normal|low)\. Reason: ([\s\S]*)$/);
    if (match) return `<span>${esc(tr("Priority changed"))}</span>: <span>${esc(priorityLabel(match[1]))}</span> → <span>${esc(priorityLabel(match[2]))}</span>. <span>${esc(tr("Reason"))}</span>: ${esc(match[3])}`;
    return null;
}
const CATS = [["roads", "🛣️", "Roads", "Roads Dept"], ["water", "💧", "Water", "Water Board"], ["power", "⚡", "Power", "Power Corp"], ["garbage", "🗑️", "Garbage", "Sanitation"], ["drain", "🌊", "Drainage", "Sanitation"], ["parks", "🌳", "Parks", "Horticulture"], ["lights", "💡", "Street lights", "Power Corp"], ["other", "📌", "Other", "General"]];
const CAT_IMAGES = {
    roads: 'https://images.unsplash.com/photo-1749407758749-88fa5e77019a?auto=format&fit=crop&w=600&h=400&q=85',
    water: 'https://images.unsplash.com/photo-1521207418485-99c705420785?auto=format&fit=crop&w=600&h=400&q=85',
    power: 'https://images.unsplash.com/photo-1664135835898-955d1e4f9800?auto=format&fit=crop&w=600&h=400&q=85',
    garbage: 'https://images.unsplash.com/photo-1532996122724-e3c354a0b15b?auto=format&fit=crop&w=600&h=400&q=85',
    drain: 'https://images.unsplash.com/photo-1741997376476-04fb29e5af7d?auto=format&fit=crop&w=600&h=400&q=85',
    parks: 'https://images.unsplash.com/photo-1643473886441-ed3c866fffea?auto=format&fit=crop&w=600&h=400&q=85',
    lights: 'https://images.unsplash.com/photo-1505209100289-b4ba97066c6d?auto=format&fit=crop&w=600&h=400&q=85',
    other: 'https://images.unsplash.com/photo-1764463263237-8cacd4226690?auto=format&fit=crop&w=600&h=400&q=85',
};
const catIcon = id => `<div class="cat-img-wrap"><img class="cat-img" src="${CAT_IMAGES[id] || ''}" alt="${id}" onerror="this.style.display='none';this.parentNode.dataset.fallback='1'"></div>`;
const KEYS = { roads: "pothole road crack", water: "water leak pipe tap", power: "power electric wire", garbage: "garbage trash waste dump", drain: "drain sewer block", parks: "park tree bench", lights: "light lamp dark" };
const LV = ["Junior Engineer", "Executive Engineer", "Department Head", "Commissioner"], SLA = [48, 24, 24, 12];
let skew = 0, role = "cit", currentUser = null, view = "home", fil = "all", T = [], savedReports = [], maps = {}, selectedMarker = null, suggestionRequest = 0, cameraStream = null, nearbyCenter = null, reportPhoto = null, reportPhotoUrl = null; const now = () => Date.now() + skew, H = 3600e3;
const API_BASE = ["localhost", "127.0.0.1"].includes(location.hostname) && location.port === "5500"
    ? `${location.protocol}//${location.hostname}:3001` : "";
const evidenceApiUrl = mediaId => `${API_BASE}/api/evidence/${encodeURIComponent(mediaId)}`;
const rawFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
    const originalUrl = String(args[0]?.url || args[0] || "");
    if (originalUrl.startsWith("/api/")) {
        args = [API_BASE ? API_BASE + originalUrl : originalUrl, { ...(args[1] || {}), credentials: "include" }];
    }
    const response = await rawFetch(...args);
    const url = String(args[0]?.url || args[0] || "");
    if (response.status === 401 && currentUser && !url.includes("/api/auth/login") && !url.includes("/api/auth/register")) {
        const isVoteRequest = url.includes("/api/complaints/") && url.endsWith("/support");
        currentUser = null; updateSession();
        if (!isVoteRequest) {
            toast("Your session expired. Please sign in again.");
            if (view !== "auth") go("auth");
        }
    }
    return response;
};
const toast = m => { const t = $("#toast"); t.textContent = m; t.style.display = "block"; clearTimeout(t.h); t.h = setTimeout(() => t.style.display = "none", 2600) };
const cat = id => CATS.find(c => c[0] == id);
const ph = (c, fx) => `<svg class="ph" viewBox="0 0 160 90"><defs><linearGradient id="g${fx}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${fx ? "#bbf7d0" : "#fecaca"}"/><stop offset="1" stop-color="${fx ? "#e0f2fe" : "#fde68a"}"/></linearGradient></defs><rect width="160" height="90" fill="url(#g${fx})"/><rect y="58" width="160" height="32" fill="${fx ? "#64748b" : "#475569"}"/><path d="M0 76H160" stroke="#fff" stroke-dasharray="10 8"/>${fx ? '<g class="tick"><circle cx="80" cy="34" r="20" fill="#10B981"/><path d="M70 34l8 8 14-16" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round"/></g>' : '<ellipse cx="80" cy="70" rx="26" ry="8" fill="#1e293b"/><path d="M58 66l-12-6M102 66l14-8M80 62v-8" stroke="#1e293b" stroke-width="2"/><text x="80" y="44" font-size="30" text-anchor="middle">' + cat(c)[1] + '</text>'}<text x="6" y="14" font-size="9" font-weight="700" fill="#1e293b">${fx ? "AFTER" : "BEFORE"}</text></svg>`;
const conf = () => { for (let i = 0; i < 40; i++) { const e = document.createElement("i"); e.className = "cf"; e.style.cssText = `left:${Math.random() * 100}vw;background:hsl(${Math.random() * 360},80%,60%);animation-delay:${Math.random() * .4}s`; document.body.appendChild(e); setTimeout(() => e.remove(), 2900) } };
const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { const t = e.target; t.classList.add("in"); io.unobserve(t); setTimeout(() => { t.classList.remove("rv", "in"); t.style.transitionDelay = "" }, 1300) } }), { threshold: .08 });
const reveal = () => $$(`#v-${view} .card:not(.rv),#v-${view} .strip>div:not(.rv),#v-${view} .cta:not(.rv)`).forEach((e, i) => { e.classList.add("rv"); e.style.transitionDelay = (i % 4) * 80 + "ms"; io.observe(e) });
let LG = ["hi", "pa"].includes(localStorage.getItem("civic-language")) ? localStorage.getItem("civic-language") : "en"; const NV = { hi: { Home: "à¤¹à¥‹à¤®", Report: "à¤¶à¤¿à¤•à¤¾à¤¯à¤¤", Track: "à¤Ÿà¥à¤°à¥ˆà¤•", Map: "à¤¨à¤•à¥à¤¶à¤¾", Wards: "à¤µà¤¾à¤°à¥à¤¡", "My reports": "à¤®à¥‡à¤°à¥€ à¤¶à¤¿à¤•à¤¾à¤¯à¤¤à¥‡à¤‚", Dashboard: "à¤¡à¥ˆà¤¶à¤¬à¥‹à¤°à¥à¤¡", "Live map": "à¤²à¤¾à¤‡à¤µ à¤¨à¤•à¥à¤¶à¤¾" }, pa: { Home: "à¨¹à©‹à¨®", Report: "à¨¸à¨¼à¨¿à¨•à¨¾à¨‡à¨¤", Track: "à¨Ÿà©à¨°à©ˆà¨•", Map: "à¨¨à¨•à¨¸à¨¼à¨¾", Wards: "à¨µà¨¾à¨°à¨¡", "My reports": "à¨®à©‡à¨°à©€à¨†à¨‚ à¨¸à¨¼à¨¿à¨•à¨¾à¨‡à¨¤à¨¾à¨‚", Dashboard: "à¨¡à©ˆà¨¸à¨¼à¨¬à©‹à¨°à¨¡", "Live map": "à¨²à¨¾à¨ˆà¨µ à¨¨à¨•à¨¸à¨¼à¨¾" } };
const animOn = () => { document.body.classList.add("anim"); clearTimeout(animOn.t); animOn.t = setTimeout(() => document.body.classList.remove("anim"), 1700) };
function seed() {
    const d = [["roads", 12, "Pothole on main road", 120, 90, -50, 1, 2], ["water", 7, "Water pipe leak", 300, 150, 3, 1, 0], ["garbage", 3, "Garbage not collected", 450, 90, 26, 0, 0], ["lights", 9, "Street light off", 180, 260, 50, 0, 0], ["drain", 12, "Blocked drain", 130, 110, -3, 3, 1], ["roads", 5, "Broken footpath", 480, 280, -1, 3, 0], ["power", 8, "Loose wire", 350, 300, -20, 1, 1], ["garbage", 12, "Overflowing bin", 250, 220, 0, 3, 0], ["parks", 2, "Broken bench", 520, 170, 30, 0, 0], ["water", 4, "No water supply", 90, 300, 8, 1, 0], ["lights", 6, "Dark lane", 400, 200, -6, 3, 0], ["roads", 9, "Road cave-in", 220, 330, 20, 1, 0]];
    d.forEach((x, i) => {
        const t = { id: 48872 - i * 2, c: x[0], ward: x[1], title: x[2], x: x[3], y: x[4], st: x[6], lv: x[7], plus: 1 + i % 4, dl: Date.now() + x[5] * H, ev: [] }; if (x[6] == 3) t.dl = Date.now() - 5 * H;
        t.ev.push([Date.now() - 60 * H, "Reported by citizen"], [Date.now() - 59 * H, "Assigned to " + cat(x[0])[3]]); if (x[6] >= 1) t.ev.push([Date.now() - 56 * H, "Work in progress"]); for (let k = 1; k <= t.lv; k++)t.ev.push([Date.now() - (30 - k * 5) * H, "âš ï¸ Escalated to " + LV[k]]); if (x[6] == 3) t.ev.push([Date.now() - 5 * H, "âœ… Resolved with proof photo"]); T.push(t)
    }); T[4].lv = 1; T[0].mine = 1;
}
const left = t => t.dl - now(), fmt = ms => { const a = Math.abs(ms), d = Math.floor(a / 24 / H), h = Math.floor(a / H % 24), m = Math.floor(a / 6e4 % 60); return (d ? d + "d " : "") + h + "h" + (d ? "" : " " + m + "m") };
const stName = t => ["Registered", "In progress", "Escalated", "Resolved"][t.st >= 3 ? 3 : t.st == 2 || t.lv > 0 && t.st < 3 ? 2 : t.st];
const col = t => t.st >= 3 ? "var(--green)" : left(t) < 0 ? "#EF4444" : "#F59E0B";
const stTag = t => { const k = t.st >= 3 ? 3 : (t.lv > 0 ? 2 : t.st); return `<span class="tag s${k}">${["Registered", "In progress", "Escalated", "Resolved"][k]}</span>` };
const dueTxt = t => t.st >= 3 ? "Done" : left(t) < 0 ? `<span class="od">Overdue ${fmt(left(t))}</span>` : "Due in " + fmt(left(t));
function tick() { let ch = 0; T.forEach(t => { if (t.st < 3 && left(t) < 0 && t.lv < 3) { t.lv++; t.dl = now() + SLA[t.lv] * H; t.ev.push([now(), "âš ï¸ Deadline missed â†’ escalated to " + LV[t.lv] + " (alert sent)"]); ch = 1; toast("Ticket #" + t.id + " auto-escalated to " + LV[t.lv]); notify("● #" + t.id + " escalated to " + LV[t.lv], t.id) } }); if (ch) paint() }
function paint() { const v = view; if (v == "home") { renderSavedMap("home"); renderSavedMap("explore") } if (v == "map") { renderSavedMap("main"); requestAnimationFrame(() => maps.main?.invalidateSize()) } if (v == "ward") { wards(); requestAnimationFrame(() => maps.ward?.invalidateSize()) } if (v == "mine") mine(); if (v == "profile") profile(); if (v == "dash") loadOfficerDashboard(); if (v == "track" && cur) showT(cur, 1) }
/* NAV */
function nav() {
    const citizen = [["home", "Home"], ["report", "Report"], ["track", "Track"], ["map", "Map"], ["ward", "Wards"]];
    const staff = [["dash", "Dashboard"], ["map", "Live map"], ["ward", "Wards"]];
    const links = ["officer", "supervisor", "department_head", "administrator"].includes(currentUser?.role) ? staff : citizen;

    $("#nav").innerHTML = links.map(x => `<button data-v="${x[0]}" class="${x[0] == view ? "on" : ""}">${window.civicI18n?.translate(x[1]) || (NV[LG] || {})[x[1]] || x[1]}</button>`).join("");
    $$("#nav button").forEach(b => b.onclick = () => go(b.dataset.v));
}
function updateSession() {
    resetDashboardForAccountChange();
    role = ["officer", "supervisor", "department_head", "administrator"].includes(currentUser?.role) ? "dept" : "cit";
    document.body.classList.toggle("dept", role === "dept");
    $("#brandT").textContent = currentUser?.department?.name || (currentUser?.role === "administrator" ? "Administrator" : "CivicTrack");
    $("#sessionLabel").textContent = currentUser ? currentUser.name : "Profile";
    const roleLabel = ({ officer: "Department officer", supervisor: "Department supervisor", department_head: "Department head", administrator: "Administrator", citizen: "Citizen" })[currentUser?.role] || "Account";
    $("#sessionHint").textContent = currentUser ? `${roleLabel}${currentUser.department?.name ? ` · ${currentUser.department.name}` : ""}` : "Sign in or create an account";
    $("#profileDropdownHeading").textContent = currentUser ? `${currentUser.name}'s account` : "Account access";
    ensureAccountMenuLinks();
    const signedIn = Boolean(currentUser), citizen = currentUser?.role === "citizen";
    [["authOpen", !signedIn], ["registerOpen", !signedIn], ["logout", signedIn], ["accountMyReports", citizen], ["accountProfile", citizen]].forEach(([id, visible]) => {
        const item = document.getElementById(id);
        if (!item) return;
        item.hidden = !visible;
        item.style.display = visible ? "" : "none";
    });
    nav();
}
function ensureAccountMenuLinks() {
    const divider = $("#profileDropdown .profile-menu-divider");
    if (!divider) return;
    [["accountMyReports", "My reports", "mine", "▤"], ["accountProfile", "Profile", "profile", "●"]].forEach(([id, label, target, icon]) => {
        if (document.getElementById(id)) return;
        const item = document.createElement("button");
        item.id = id; item.type = "button"; item.className = "profile-menu-item"; item.setAttribute("role", "menuitem");
        item.innerHTML = `<span aria-hidden="true">${icon}</span> ${label}`;
        item.addEventListener("click", () => { closeAccountMenu(); go(target); });
        divider.before(item);
    });
}
function go(v) {
    if (v === "report" && currentUser?.role !== "citizen") { toast("Sign in with a citizen account to submit a report"); v = "auth"; }
    if ((v === "dash" || v === "mine" || v === "profile") && !currentUser) { toast("Sign in to view this page"); v = "auth"; }
    if (v === "dash" && !["officer", "supervisor", "department_head", "administrator"].includes(currentUser?.role)) { toast("This page is for department staff"); v = "home"; }
    if (v === "mine" && currentUser?.role !== "citizen") v = "home";
    if (v === "profile" && currentUser?.role !== "citizen") v = "home";
    if (v !== "report") {
        stopCameraStream();
        if (view === "report") {
            if (reportPhotoUrl) URL.revokeObjectURL(reportPhotoUrl);
            reportPhoto = null; reportPhotoUrl = null;
            $("#photoPreview").removeAttribute("src"); $("#photoPreview").hidden = true;
            $("#cameraStart").textContent = tr("📍 Allow location & open camera");
            $("#photoNotice").textContent = tr("Your report photo will be shown publicly on the map with an approximate location. Avoid faces and private details.");
        }
    }
    view = v; document.body.classList.toggle("landing-active", v === "home"); $$(".view").forEach(e => e.classList.toggle("on", e.id == "v-" + v)); nav(); if (v == "report") wiz(1); animOn(); paint(); reveal(); scrollTo(0, 0); window.civicI18n?.localize(document.getElementById("v-" + v) || document.body); requestAnimationFrame(() => { ["home", "explore"].forEach(name => { if (v === "home") maps[name]?.invalidateSize(); }); maps[v === "report" ? "pick" : v === "map" ? "main" : ""]?.invalidateSize(); });
}
window.go = go;
function closeAccountMenu() { $("#profileDropdown").hidden = true; $("#profileTrigger").setAttribute("aria-expanded", "false"); }
$("#profileTrigger").onclick = () => { const menu = $("#profileDropdown"), opening = menu.hidden; menu.hidden = !opening; $("#profileTrigger").setAttribute("aria-expanded", String(opening)); };
$("#authOpen").onclick = () => { closeAccountMenu(); go("auth"); };
$("#registerOpen").onclick = () => { closeAccountMenu(); go("register"); };
$("#departmentOpen").onclick = () => { closeAccountMenu(); go("department-login"); };
$("#logout").onclick = async () => { closeAccountMenu(); await fetch("/api/auth/logout", { method: "POST" }).catch(() => { }); currentUser = null; updateSession(); toast("Signed out"); go("home"); };
document.addEventListener("click", event => { if (!$("#accountMenu").contains(event.target)) closeAccountMenu(); });
document.addEventListener("keydown", event => { if (event.key === "Escape") { closeAccountMenu(); $("#profileTrigger").focus(); } });
async function loadSession() { try { const response = await fetch("/api/auth/me"); if (!response.ok) throw new Error(); currentUser = (await response.json()).user; } catch { currentUser = null; } updateSession(); }
async function submitAuth(form, endpoint) {
    const fields = Object.fromEntries(new FormData(form)); const message = form.id === "registerForm" ? $("#registerMessage") : form.id === "departmentLoginForm" ? $("#departmentAuthMessage") : $("#authMessage"); message.textContent = "";
    try {
        const response = await fetch(`/api/auth/${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields) });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            const contentType = response.headers.get("content-type") || "unknown response type";
            throw new Error(payload.error?.message || `Account request failed (HTTP ${response.status}; ${contentType}).`);
        }
        currentUser = payload.user; updateSession(); form.reset(); toast(window.civicI18n?.translate("Signed in successfully") || "Signed in successfully");
        go(["officer", "supervisor", "department_head", "administrator"].includes(currentUser.role) ? "dash" : "home");
    } catch (error) { message.textContent = error.message; }
}
$("#loginForm").onsubmit = event => { event.preventDefault(); submitAuth(event.currentTarget, "login"); };
$("#departmentLoginForm").onsubmit = event => { event.preventDefault(); submitAuth(event.currentTarget, "login"); };
$("#registerForm").onsubmit = event => { event.preventDefault(); submitAuth(event.currentTarget, "register"); };
$("#openRegister").onclick = () => go("register");
$("#openLogin").onclick = () => go("auth");
$("#openCitizenLogin").onclick = () => go("auth");
$$('footer [data-view]').forEach(link => link.addEventListener("click", event => { event.preventDefault(); go(link.dataset.view); }));
window.refreshLocalizedUI = () => {
    LG = window.CIVIC_LANGUAGE || "en";
    nav();
    if (typeof renderCats === 'function') renderCats();
    if (view === "home") {
        if (maps.home) renderSavedMap("home");
        if (maps.explore) renderSavedMap("explore");
        loadPublicMetrics();
    }
    if (view === "report") {
        wiz(R.step);
    }
    if (view === "map" && maps.main) renderSavedMap("main");
    if (view === "ward") {
        wards();
        const wardMap = $("#wardMap");
        if (wardMap) wardMap.setAttribute("aria-label", tr("Map of four Ludhiana ward regions with public report pins"));
        const wardLayers = maps.wardAreas?.getLayers?.() || [];
        LUDHIANA_WARDS.forEach((ward, index) => wardLayers[index]?.setTooltipContent(tr(ward.name)));
    }
    if (view === "dash" && dashboardLoaded) { renderDashboardKpis(); renderDashboardQueue(); }
    window.civicI18n?.localize(document.body);
};
$("#lang").onchange = event => window.civicI18n?.setLanguage(event.currentTarget.value);
const welcomeSetup = $("#welcomeSetup");
const locationSetup = $("#locationSetup");
const startupSetupKey = "civic-startup-setup-v2";
const locationPromptSessionKey = "civic-location-prompt-dismissed";
if (welcomeSetup && !localStorage.getItem(startupSetupKey)) {
    $("#welcomeLanguage").value = LG;
    welcomeSetup.showModal();
}
$("#welcomeLanguageForm")?.addEventListener("submit", event => {
    event.preventDefault();
    const selectedLanguage = $("#welcomeLanguage").value;
    window.civicI18n?.setLanguage(selectedLanguage);
    $("#lang").value = selectedLanguage;
    welcomeSetup.close("language-selected");
});
welcomeSetup?.addEventListener("close", () => {
    if (welcomeSetup.returnValue === "language-selected" && !localStorage.getItem(startupSetupKey)) {
        locationSetup?.showModal();
    }
});
$("#allowWelcomeLocation")?.addEventListener("click", async () => {
    const status = $("#welcomeLocationStatus");
    status.textContent = "Requesting location permission…";
    try {
        showNearbyReportsAt(await requestDeviceLocation());
        localStorage.setItem(startupSetupKey, "done");
        sessionStorage.setItem(locationPromptSessionKey, "done");
        locationSetup.close();
    } catch (error) {
        status.textContent = error.message + " You can continue without location.";
        $("#skipWelcomeLocation").focus();
    }
});
$("#skipWelcomeLocation")?.addEventListener("click", () => {
    localStorage.setItem(startupSetupKey, "done");
    sessionStorage.setItem(locationPromptSessionKey, "done");
    locationSetup.close();
});
locationSetup?.addEventListener("close", () => {
    if (locationSetup.returnValue !== "") sessionStorage.setItem(locationPromptSessionKey, "done");
});
const supportEmail = document.querySelector('meta[name="support-email"]')?.content.trim() || "";
if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(supportEmail)) {
    $("#contactStatus").hidden = true; $("#contactEmailRow").hidden = false;
    $("#contactEmail").href = `mailto:${supportEmail}`; $("#contactEmail").textContent = supportEmail;
}
/* HOME */
$("#cats").innerHTML = CATS.map(c => `<div class="card cat" data-c="${c[0]}">${catIcon(c[0])}<span class="cat-label">${c[2]}</span></div>`).join("");
$$("#cats .cat").forEach(e => e.onclick = () => { R.cat = e.dataset.c; go("report") });
$("#q").onkeydown = e => { if (e.key == "Enter") { R.cat = guess($("#q").value); $("#desc").value = $("#q").value; go("report") } };
/* REPORT */
let R = { step: 1, cat: "roads", latitude: null, longitude: null }; const guess = s => { s = s.toLowerCase(); for (const k in KEYS) if (KEYS[k].split(" ").some(w => s.includes(w))) return k; return "roads" };

const MAP_CENTER = [22.5726, 88.3639];
const NEARBY_RADIUS_METERS = 5000;
// Broad distance limits are for the current demonstration/testing setup.
const REPORT_PIN_RADIUS_METERS = 10000;
const RESOLUTION_EVIDENCE_RADIUS_METERS = 10000;
let deviceLocation = null, locationRequestPromise = null, reportLocationAnchor = null, reportLocationCircle = null, gpsAccuracyCircle = null, currentLocationMarker = null;
function requestDeviceLocation() {
    if (deviceLocation) return Promise.resolve(deviceLocation);
    if (locationRequestPromise) return locationRequestPromise;
    if (!navigator.geolocation) return Promise.reject(new Error("This browser does not support location access."));
    locationRequestPromise = new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            position => {
                deviceLocation = { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
                reportLocationAnchor = deviceLocation;
                syncReportLocationMap();
                resolve(deviceLocation);
            },
            error => reject(new Error(error.code === error.PERMISSION_DENIED
                ? "Location access was denied. Allow it in your browser settings to continue."
                : error.code === error.POSITION_UNAVAILABLE
                    ? "Your location is unavailable right now. Try again."
                    : "Location took too long. Try again.")),
            { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
        );
    }).finally(() => { locationRequestPromise = null; });
    return locationRequestPromise;
}
function requestCurrentLiveLocation() {
    if (!navigator.geolocation) return Promise.reject(new Error("Live location is required to verify ward eligibility."));
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
        position => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude, accuracyMeters: position.coords.accuracy }),
        error => reject(new Error(error.code === error.PERMISSION_DENIED
            ? "Allow live location access to verify your ward."
            : "Could not get your live location. Try again in an area with a clearer GPS signal.")),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    ));
}
function showNearbyReportsAt(location) {
    nearbyCenter = location;
    const center = [location.latitude, location.longitude];
    ["home", "explore", "main"].forEach(which => { maps[which + "HasFit"] = true; });
    requestAnimationFrame(() => requestAnimationFrame(() => {
        ["home", "explore", "main"].forEach(which => {
            const map = maps[which];
            if (!map) return;
            map.invalidateSize({ pan: false });
            map.setView(center, 14, { animate: false });
        });
    }));
    ["home", "explore", "main"].forEach(which => { if (maps[which]) renderSavedMap(which); });
    const button = $("#nearbyReports");
    if (button) { button.textContent = "Show all reports"; button.setAttribute("aria-pressed", "true"); }
    const status = $("#nearbyStatus");
    if (status) status.textContent = "Finding public reports within 5 km…";
    ["home", "explore", "main"].forEach(renderSavedMap);
}
function stopCameraStream() {
    if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
    const video = $("#cameraPreview");
    if (video) { video.srcObject = null; video.hidden = true; }
    const startButton = $("#cameraStart"), captureButton = $("#capturePhoto");
    if (startButton && captureButton) { startButton.hidden = false; captureButton.hidden = true; }
}
function showReportPhoto(blob, notice) {
    if (reportPhotoUrl) URL.revokeObjectURL(reportPhotoUrl);
    reportPhoto = blob;
    reportPhotoUrl = URL.createObjectURL(blob);
    $("#photoPreview").src = reportPhotoUrl;
    $("#photoPreview").hidden = false;
    $("#capturePhoto").hidden = true;
    $("#cameraStart").hidden = false;
    $("#cameraStart").textContent = "📷 Retake live photo";
    $("#photoNotice").textContent = notice;
}
async function normalizeSelectedPhoto(file) {
    if (!file || !file.type.startsWith("image/")) throw new Error("Choose an image from your camera or photo library.");
    const bitmap = await createImageBitmap(file);
    try {
        const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .82));
        if (!blob) throw new Error("The selected photo could not be processed. Try another image.");
        if (blob.size > 5 * 1024 * 1024) throw new Error("The photo exceeds the 5 MB upload limit. Choose a smaller image.");
        return blob;
    } finally { bitmap.close?.(); }
}
function distanceMeters(from, to) {
    const radians = value => value * Math.PI / 180;
    const dLat = radians(to.latitude - from.latitude), dLng = radians(to.longitude - from.longitude);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function mapError(id, message) { const el = $(id); if (el) el.innerHTML = '<div class="map-fallback" role="status">' + esc(message) + '</div>'; }
function makeLeafletMap(id, zoom) {
    const element = $(id); if (!element) return null;
    const messageId = id === "#homeMap" ? "#homeMapMessage" : id === "#exploreMap" ? "#exploreMapMessage" : id === "#wardMap" ? "#wardMapMessage" : "#mapMessage";
    if (!window.L) { mapError(id, "The map library could not load. Use manual coordinates for reporting or a ticket ID to track."); const message = $(messageId); if (message) message.textContent = "The interactive map could not be initialized."; const manual = $("#manualLocation"); if (manual) manual.hidden = false; return null; }
    const map = window.L.map(element, { scrollWheelZoom: false, preferCanvas: true }).setView(MAP_CENTER, zoom);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a>' }).addTo(map);
    map.on("tileerror", () => { const status = $(messageId); if (status) status.textContent = "Map tiles are unavailable. Public report data may still be loaded."; });
    return map;
}
function initializeMaps() {
    if (!maps.home) maps.home = makeLeafletMap("#homeMap", 12);
    if (!maps.explore) maps.explore = makeLeafletMap("#exploreMap", 12);
    if (!maps.main) maps.main = makeLeafletMap("#mainMap", 12);
    if (!maps.pick) {
        $("#pickMap").onclick = null;
        maps.pick = makeLeafletMap("#pickMap", 18);
        if (!maps.pick) return;
        maps.pick.on("click", e => setReportLocation(e.latlng.lat, e.latlng.lng));
        maps.pick.on("tileerror", () => { $("#manualLocation").hidden = false; $("#locationStatus").textContent = "Map tiles are unavailable. Enter coordinates manually within 10 km of the GPS pin."; });
    }
    syncReportLocationMap();
    if (R.latitude !== null && R.longitude !== null) setReportLocation(R.latitude, R.longitude, false);
}
function syncReportLocationMap() {
    if (!maps.pick || !window.L || !reportLocationAnchor) return;
    const center = [reportLocationAnchor.latitude, reportLocationAnchor.longitude];
    maps.pick.setView(center, 19, { animate: false });
    if (!reportLocationCircle) reportLocationCircle = window.L.circle(center, { radius: REPORT_PIN_RADIUS_METERS, color: "#f97316", weight: 3, fillColor: "#fb923c", fillOpacity: .2 }).addTo(maps.pick);
    else reportLocationCircle.setLatLng(center);
    if (!gpsAccuracyCircle) gpsAccuracyCircle = window.L.circle(center, { radius: Math.max(1, reportLocationAnchor.accuracy || 1), color: "#2563eb", weight: 2, dashArray: "6 5", fillColor: "#3b82f6", fillOpacity: .08 }).addTo(maps.pick);
    else { gpsAccuracyCircle.setLatLng(center); gpsAccuracyCircle.setRadius(Math.max(1, reportLocationAnchor.accuracy || 1)); }
    if (!currentLocationMarker) currentLocationMarker = window.L.circleMarker(center, { radius: 8, color: "#fff", weight: 3, fillColor: "#2563eb", fillOpacity: 1 }).bindTooltip("Your current GPS position", { permanent: true, direction: "top" }).addTo(maps.pick);
    else currentLocationMarker.setLatLng(center);
    maps.pick.setMaxBounds(reportLocationCircle.getBounds().pad(.2));
    requestAnimationFrame(() => maps.pick?.invalidateSize({ pan: false }));
}
function setReportLocation(latitude, longitude, search = true) {
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return toast("Enter valid latitude and longitude.");
    if (reportLocationAnchor && distanceMeters(reportLocationAnchor, { latitude, longitude }) > REPORT_PIN_RADIUS_METERS) {
        if (selectedMarker && R.latitude !== null && R.longitude !== null) selectedMarker.setLatLng([R.latitude, R.longitude]);
        $("#locationStatus").textContent = "Choose a pin within 10 km of your current GPS location. The orange circle shows the allowed area.";
        return;
    }
    R.latitude = latitude; R.longitude = longitude;
    if (maps.pick && window.L) {
        const point = [latitude, longitude];
        if (selectedMarker) selectedMarker.setLatLng(point); else selectedMarker = window.L.marker(point, { draggable: true }).addTo(maps.pick);
        selectedMarker.off("dragend").on("dragend", () => { const p = selectedMarker.getLatLng(); setReportLocation(p.lat, p.lng); });
        maps.pick.setView(point, Math.max(maps.pick.getZoom(), 15));
    }
    $("#manualLat").value = latitude.toFixed(6); $("#manualLng").value = longitude.toFixed(6);
    $("#locationStatus").textContent = "Selected location " + latitude.toFixed(5) + ", " + longitude.toFixed(5) + ". You may adjust it within 10 km of your GPS location.";
    if (search) dupCheck();
}
function drawMap(id, pick) {
    if (id === "#pickMap") { initializeMaps(); requestAnimationFrame(() => maps.pick && maps.pick.invalidateSize()); }
    else if (id === "#homeMap") { initializeMaps(); renderSavedMap("home"); renderSavedMap("explore"); }
    else if (id === "#exploreMap") { initializeMaps(); renderSavedMap("explore"); }
    else if (id === "#mainMap") { initializeMaps(); renderSavedMap("main"); }
}
function mapUI() {
    $("#mapCategory").innerHTML = '<option value="all">All categories</option>' + CATS.map(c => '<option value="' + esc(c[0]) + '">' + esc(c[2]) + '</option>').join("");
    $("#mapCategory").onchange = () => renderSavedMap("main");
    $("#mapStatus").onchange = () => renderSavedMap("main");
    $("#mapRefresh").onclick = () => { mapDataCache.clear(); renderSavedMap("main"); };
    $("#nearbyReports").onclick = async () => {
        const button = $("#nearbyReports"), status = $("#nearbyStatus");
        if (nearbyCenter) {
            nearbyCenter = null;
            ["home", "explore", "main"].forEach(which => { maps[which + "HasFit"] = false; });
            button.textContent = "Show nearby reports"; button.setAttribute("aria-pressed", "false");
            status.textContent = "Showing all public reports.";
            return ["home", "explore", "main"].forEach(renderSavedMap);
        }
        button.disabled = true; status.textContent = "Requesting your location…";
        try {
            showNearbyReportsAt(await requestDeviceLocation());
        } catch (error) {
            status.textContent = error.message;
        } finally { button.disabled = false; }
    };
}
function markerColor(report) { return report.isOverdue || report.isEscalated ? "#dc2626" : report.status === "closed" ? "#059669" : "#ea7a18"; }
function publicStatusName(status) { return ({ assigned: "Received by department", in_progress: "Department work underway", supervisor_review: "Supervisor reviewing completed work", resolution_pending_confirmation: "Resolution ready for review", reopened: "Reopened for follow-up", closed: "Closed" })[status] || "Registered"; }
function showMapReport(report, which = "main") {
    const target = which === "home" || which === "explore" ? $(which === "home" ? "#homeMapDetail" : "#exploreMapDetail") : $("#selectedMapReport") || $("#popup");
    if (!target) return;
    target.replaceChildren();
    const eyebrow = document.createElement("p"); eyebrow.className = "eyebrow"; eyebrow.textContent = "PUBLIC TICKET";
    const title = document.createElement("h3"); title.textContent = report.ticketId;
    const summary = document.createElement("p"), category = document.createElement("b"); category.textContent = report.category?.label || "Issue";
    const statusName = publicStatusName(report.status);
    summary.append(category, document.createTextNode(" · " + (window.civicI18n?.translate(statusName) || statusName)));
    const privacy = document.createElement("p"); privacy.className = "mut"; privacy.textContent = "Approximate map location; no reporter details are public.";
    const track = document.createElement("button"); track.type = "button"; track.className = "btn rust"; track.textContent = "Open ticket timeline"; track.addEventListener("click", () => trackSavedComplaint(report.ticketId));
    if (report.isDemo) {
        const demo = document.createElement("p"); demo.className = "public-demo-label"; demo.textContent = tr("SEEDED DEMO SCENARIO · NOT A REAL COMPLAINT");
        target.append(eyebrow, title, demo, summary, privacy, track);
    } else target.append(eyebrow, title, summary, privacy, track);
    target.hidden = false;
    window.civicI18n?.localize(target);
}
function refreshSavedMaps() { mapDataCache.clear(); loadPublicMetrics(); if (maps.home) renderSavedMap("home"); if (maps.main) renderSavedMap("main"); }
const mapDataCache = new Map();
async function publicMapData(category, status) {
    const viewerKey = currentUser?.id || "anonymous";
    const key = viewerKey + ":" + category + ":" + status, now = Date.now(), cached = mapDataCache.get(key);
    if (cached?.expires > now) return cached.promise;
    const controller = new AbortController();
    let timeoutId;
    const request = fetch("/api/complaints/map?category=" + encodeURIComponent(category) + "&status=" + encodeURIComponent(status), { signal: controller.signal, cache: "no-store" }).then(async response => {
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error?.message || "Public reports could not be loaded.");
        if (!payload || !Array.isArray(payload.reports)) throw new Error("The public reports response was incomplete. Please try again.");
        return payload;
    });
    const timeout = new Promise((_, reject) => {
        timeoutId = setTimeout(() => { controller.abort(); reject(new Error("Public reports took too long to load. Please try again.")); }, 10000);
    });
    const promise = Promise.race([request, timeout]).finally(() => clearTimeout(timeoutId));
    mapDataCache.set(key, { expires: now + 30000, promise });
    try { return await promise; } catch (error) {
        // Keep failures briefly cached so the five-second page refresh loop does not
        // erase the error message and immediately start another hanging request.
        mapDataCache.set(key, { expires: Date.now() + 15000, promise });
        throw error;
    }
} async function renderSavedMap(which) {
    const map = maps[which]; if (!map) return;
    const statusNode = $(which === "home" ? "#homeMapMessage" : which === "explore" ? "#exploreMapMessage" : "#mapMessage");
    if (statusNode) statusNode.textContent = "Loading public reportsâ€¦";
    try {
        const category = which === "main" ? $("#mapCategory").value : "all";
        const status = which === "main" ? $("#mapStatus").value : "all";
        const payload = await publicMapData(category, status);
        const groupName = which + "Markers";
        if (!maps[groupName]) maps[groupName] = window.L.layerGroup().addTo(map); else maps[groupName].clearLayers();
        const allReports = payload.reports || [];
        const isNearby = ["home", "explore", "main"].includes(which) && Boolean(nearbyCenter);
        const reports = isNearby ? allReports.filter(report => distanceMeters(nearbyCenter, report) <= NEARBY_RADIUS_METERS) : allReports;
        const nearbyLayerName = which + "NearbyLayer";
        if (isNearby) {
            if (!maps[nearbyLayerName]) maps[nearbyLayerName] = window.L.layerGroup().addTo(map);
            maps[nearbyLayerName].clearLayers();
            window.L.circle([nearbyCenter.latitude, nearbyCenter.longitude], { radius: NEARBY_RADIUS_METERS, color: "#f0a36c", weight: 1.5, fillColor: "#f0a36c", fillOpacity: .08 }).addTo(maps[nearbyLayerName]);
            window.L.circleMarker([nearbyCenter.latitude, nearbyCenter.longitude], { radius: 7, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1 }).bindTooltip("Your location").addTo(maps[nearbyLayerName]);
        } else if (maps[nearbyLayerName]) maps[nearbyLayerName].clearLayers();
        if (statusNode) {
            if (!reports.length && isNearby) statusNode.textContent = "No public reports found within 5 km. Your location is shown on the map.";
            else if (!reports.length && which === "main") statusNode.textContent = "No saved complaints with locations match these filters. Reports without a pin do not appear.";
            else if (!reports.length) statusNode.textContent = "No public reports with mapped locations are available yet.";
            else if (isNearby) statusNode.textContent = reports.length + " nearby public reports shown within 5 km. Report locations are approximate.";
            else statusNode.textContent = (window.civicI18n?.translate("{{count}} public mapped reports shown. Citizen details and staff notes are omitted.") || "{{count}} public mapped reports shown. Citizen details and staff notes are omitted.").replace("{{count}}", String(reports.length));
        }
        if (which === "main") renderPublicReportCards(reports, map);
        const locations = new Map();
        reports.forEach(report => {
            const key = report.latitude + "," + report.longitude;
            if (!locations.has(key)) locations.set(key, []);
            locations.get(key).push(report);
        });
        let markerIndex = 0, activeMarker = null;
        for (const reportsAtLocation of locations.values()) reportsAtLocation.forEach((report, locationIndex) => {
            let point = [report.latitude, report.longitude];
            if (reportsAtLocation.length > 1) {
                const center = map.latLngToLayerPoint(point), angle = locationIndex * 2 * Math.PI / reportsAtLocation.length;
                const spread = Math.min(24, 12 + reportsAtLocation.length * 2);
                point = map.layerPointToLatLng([center.x + Math.cos(angle) * spread, center.y + Math.sin(angle) * spread]);
            }
            const color = markerColor(report);
            const baseFilter = "drop-shadow(0 2px 3px #07101999)";
            const pin = `<svg aria-hidden="true" viewBox="0 0 32 42" width="34" height="42" xmlns="http://www.w3.org/2000/svg"><path fill="${color}" stroke="#fff" stroke-width="1.5" d="M16 1C7.72 1 1 7.72 1 16c0 10.7 15 25 15 25s15-14.3 15-25C31 7.72 24.28 1 16 1Z"/><circle cx="16" cy="16" r="5" fill="#fff"/></svg>`;
            const icon = window.L.divIcon({ className: "", html: `<span role="img" aria-label="${publicStatusName(report.status)}" data-base-filter="${baseFilter}" style="display:block;width:34px;height:42px;filter:${baseFilter};transition:filter .18s,transform .18s">${pin}</span>`, iconSize: [38, 42], iconAnchor: [19, 40] });
            const marker = window.L.marker(point, { icon, keyboard: true, title: `${publicStatusName(report.status)} · ${report.ticketId}` });
            const activate = () => { if (activeMarker) { const oldIcon = activeMarker.getElement()?.firstElementChild; if (oldIcon) { oldIcon.style.transform = ""; oldIcon.style.filter = oldIcon.dataset.baseFilter || "drop-shadow(0 2px 3px #07101999)"; } activeMarker.getElement()?.classList.remove("is-selected"); } activeMarker = marker; const currentIcon = marker.getElement()?.firstElementChild; if (currentIcon) { currentIcon.style.transform = "translateY(-3px) scale(1.13)"; currentIcon.style.filter = `${currentIcon.dataset.baseFilter || ""} drop-shadow(0 0 5px #f0a36c)`; } marker.getElement()?.classList.add("is-selected"); showMapReport(report, which); };
            marker.on("click", activate).on("add", () => {
                const path = marker.getElement(); if (!path) return;
                path.setAttribute("tabindex", "0"); path.setAttribute("role", "button"); path.setAttribute("aria-label", [report.ticketId, window.civicI18n?.translate(report.category?.label || "Issue") || report.category?.label || "Issue", window.civicI18n?.translate(publicStatusName(report.status)) || publicStatusName(report.status), window.civicI18n?.translate("Approximate public location.") || "Approximate public location."].join(" · "));
                path.style.setProperty("--marker-delay", Math.min(markerIndex++ * 24, 650) + "ms");
                path.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } });
                path.addEventListener("focus", activate); path.addEventListener("mouseenter", activate);
            });
            marker.addTo(maps[groupName]);
        });
        if (reports.length && !maps[which + "HasFit"]) { map.fitBounds(window.L.latLngBounds(reports.map(report => [report.latitude, report.longitude])).pad(.15), { maxZoom: 14 }); maps[which + "HasFit"] = true; }
    } catch (error) { if (statusNode) statusNode.textContent = window.civicI18n?.translate(error.message) || error.message; }
}
function renderPublicReportCards(reports, map) {
    const list = $("#nearbyIssueList"); if (!list) return;
    const selected = $("#selectedMapReport"); if (selected) { selected.hidden = true; selected.replaceChildren(); }
    if (!reports.length) { list.innerHTML = '<p class="mut">No public reports match the current filters or nearby area.</p>'; return; }
    list.innerHTML = reports.slice(0, 40).map((report, i) => {
        const photoUrl = report.photoUrl ? `${API_BASE}${report.photoUrl}` : null;
        const image = photoUrl
            ? `<img src="${esc(photoUrl)}" alt="Citizen-uploaded photo for ${esc(report.category?.label || "civic issue")} report" loading="lazy">`
            : '<div role="img" aria-label="No report photo uploaded" style="display:grid;place-items:center;min-height:150px;padding:12px;background:#17232e;color:#aab5be;text-align:center">No report photo uploaded</div>';
        const status = tr(publicStatusName(report.status));
        const distance = nearbyCenter ? `<span>${(distanceMeters(nearbyCenter, report) / 1000).toFixed(1)} km away</span>` : "";
        return `<article class="public-report-card" data-report-card="${i}">${image}<span class="public-report-copy"><strong>${esc(report.category?.label || "Civic issue")}</strong><span>${esc(report.ticketId)} · ${esc(status)}</span><span>Priority: ${esc(PRIORITY_LABELS[report.priority] || "Normal")}</span><span>${new Date(report.createdAt).toLocaleString("en-IN", { dateStyle: "medium" })} ${distance}</span><button type="button" class="btn line" data-focus-report="${i}">Focus map</button><div class="report-social-actions"><button type="button" class="btn line" data-report-votes="${i}" ${report.supportedByMe ? "disabled" : ""}>Vote (${Number(report.supportCount || 0)})</button><button type="button" class="btn line" data-report-comments="${i}">Comments · ${Number(report.commentCount || 0)}</button></div><section class="report-comments" data-comments-panel="${i}" hidden><div data-comments-list></div><form data-comment-form="${i}"><textarea name="body" maxlength="1000" rows="2" placeholder="Add a comment" required></textarea><button type="submit" class="btn rust">Post comment</button></form><p class="mut" data-comments-message role="status"></p></section></span></article>`;
    }).join("");
    const focusReport = index => {
        const report = reports[Number(index)]; if (!report) return;
        map.setView([report.latitude, report.longitude], Math.max(map.getZoom(), 16));
        showMapReport(report, "main");
    };
    list.querySelectorAll("[data-focus-report]").forEach(button => button.addEventListener("click", () => focusReport(button.dataset.focusReport)));
    list.querySelectorAll("[data-report-votes]").forEach(button => button.addEventListener("click", async () => {
        const index = button.dataset.reportVotes, report = reports[Number(index)];
        if (button.dataset.votePending === "true") return;
        if (currentUser?.role !== "citizen") {
            try {
                const sessionUrl = `${API_BASE}/api/auth/me`;
                const sessionResponse = await rawFetch(sessionUrl, { credentials: "include" });
                const sessionPayload = await sessionResponse.json().catch(() => ({}));
                if (sessionResponse.ok) { currentUser = sessionPayload.user || null; updateSession(); }
            } catch { }
            if (currentUser?.role !== "citizen") {
                toast(currentUser ? "A citizen account is required to vote." : "Your session is not active. Sign in from your account menu to vote.");
                return;
            }
        }
        if (report.supportedByMe) return;
        let liveLocation;
        try { liveLocation = await requestCurrentLiveLocation(); }
        catch (error) { toast(error.message); return; }
        button.dataset.votePending = "true";
        const previousCount = Number(report.supportCount || 0);
        report.supportCount = previousCount + 1;
        report.supportedByMe = true;
        button.textContent = `Vote (${report.supportCount})`;
        try {
            const response = await fetch(`/api/complaints/${encodeURIComponent(report.ticketId)}/support`, {
                method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ location: liveLocation })
            });
            const payload = await response.json().catch(() => ({}));
            if (response.status === 401) throw new Error("Your session is not active. Sign in from your account menu to vote.");
            if (!response.ok) throw new Error(payload.error?.message || "Could not cast your vote.");
            report.supportCount = payload.supportCount;
            button.textContent = `Vote (${report.supportCount})`;
            button.disabled = true;
        } catch (error) {
            report.supportCount = previousCount;
            report.supportedByMe = false;
            button.textContent = `Vote (${previousCount})`;
            toast(error.message);
        } finally { delete button.dataset.votePending; }
    }));
    list.querySelectorAll("[data-report-comments]").forEach(button => button.addEventListener("click", async () => {
        const report = reports[Number(button.dataset.reportComments)]; if (!report) return;
        const panel = list.querySelector(`[data-comments-panel="${button.dataset.reportComments}"]`);
        panel.hidden = !panel.hidden;
        if (panel.hidden || panel.dataset.loaded) return;
        try {
            const response = await fetch(`/api/complaints/${encodeURIComponent(report.ticketId)}/comments`);
            const payload = await response.json().catch(() => ({})); if (!response.ok) throw new Error(payload.error?.message || "Could not load comments.");
            renderReportComments(panel, report, payload.comments || []); panel.dataset.loaded = "true";
        } catch (error) { panel.querySelector("[data-comments-message]").textContent = error.message; }
    }));
    list.querySelectorAll("[data-comment-form]").forEach(form => form.addEventListener("submit", async event => {
        event.preventDefault(); const report = reports[Number(form.dataset.commentForm)]; if (!report) return;
        if (currentUser?.role !== "citizen") { toast("Sign in with a citizen account to comment"); go("auth"); return; }
        const message = form.parentElement.querySelector("[data-comments-message]"), field = form.elements.body;
        try {
            let location = null;
            try { location = await requestCurrentLiveLocation(); } catch { }
            const response = await fetch(`/api/complaints/${encodeURIComponent(report.ticketId)}/comments`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: field.value, location }) });
            const payload = await response.json().catch(() => ({})); if (!response.ok) throw new Error(payload.error?.message || "Could not post comment.");
            report.commentCount = Number(report.commentCount || 0) + 1; field.value = "";
            try {
                const sortedResponse = await fetch(`/api/complaints/${encodeURIComponent(report.ticketId)}/comments`);
                const sortedPayload = await sortedResponse.json().catch(() => ({}));
                if (sortedResponse.ok) renderReportComments(form.parentElement, report, sortedPayload.comments || []);
                else form.parentElement.querySelector("[data-comments-list]").append(createCommentNode(payload.comment, report));
            } catch { form.parentElement.querySelector("[data-comments-list]").append(createCommentNode(payload.comment, report)); }
            list.querySelector(`[data-report-comments="${form.dataset.commentForm}"]`).textContent = `Comments · ${report.commentCount}`;
            message.textContent = "Comment posted.";
        } catch (error) { message.textContent = error.message; }
    }));
}

function commentInitials(name) { return String(name || "Citizen").trim().split(/\s+/).slice(0, 2).map(part => part[0] || "").join("").toUpperCase() || "C"; }
function createCommentNode(comment, report) {
    const article = document.createElement("article"); article.className = "report-comment";
    const initials = commentInitials(comment.userName);
    article.innerHTML = `<span class="comment-avatar" aria-label="${esc(comment.userName)} profile">${esc(initials)}</span><div class="comment-body"><b>${esc(comment.userName)}</b><p>${esc(comment.body)}</p><small>${new Date(comment.updatedAt || comment.createdAt).toLocaleString("en-IN")}${comment.updatedAt && comment.createdAt !== comment.updatedAt ? " · edited" : ""}</small>${comment.canEdit ? `<div class="comment-controls"><button type="button" data-edit-comment="${esc(comment.id)}">Edit</button><button type="button" data-delete-comment="${esc(comment.id)}">Delete</button></div>` : ""}</div>`;
    const editButton = article.querySelector("[data-edit-comment]");
    editButton?.addEventListener("click", async () => {
        const edited = prompt("Edit your comment", comment.body); if (edited === null || edited.trim() === comment.body) return;
        try {
            const response = await fetch(`/api/complaints/${encodeURIComponent(report.ticketId)}/comments/${encodeURIComponent(comment.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: edited }) });
            const payload = await response.json().catch(() => ({})); if (!response.ok) throw new Error(payload.error?.message || "Could not edit comment.");
            article.replaceWith(createCommentNode(payload.comment, report));
        } catch (error) { toast(error.message); }
    });
    article.querySelector("[data-delete-comment]")?.addEventListener("click", async () => {
        if (!confirm("Delete your comment?")) return;
        try {
            const response = await fetch(`/api/complaints/${encodeURIComponent(report.ticketId)}/comments/${encodeURIComponent(comment.id)}`, { method: "DELETE" });
            if (!response.ok) { const payload = await response.json().catch(() => ({})); throw new Error(payload.error?.message || "Could not delete comment."); }
            article.remove(); report.commentCount = Math.max(0, Number(report.commentCount || 0) - 1);
            const card = article.closest("[data-report-card]");
            card?.querySelector(`[data-report-comments]`).replaceChildren(document.createTextNode(`Comments · ${report.commentCount}`));
        } catch (error) { toast(error.message); }
    });
    return article;
}
function renderReportComments(panel, report, comments) {
    const list = panel.querySelector("[data-comments-list]"); list.replaceChildren(...comments.map(comment => createCommentNode(comment, report)));
}
const ST = ["Choose category", "Describe and photograph the issue", "Pin the location", "Done!"];
function wiz(n) {
    if (n !== 1) stopCameraStream();
    R.step = n; $("#steps").innerHTML = [1, 2, 3].map(i => `<i class="${i <= n ? "on" : ""}"></i>`).join(""); $("#stepT").textContent = n < 4 ? `Step ${n} of 3 · ${ST[n - 1]}` : "Ticket created";[1, 2, 3, 4].forEach(i => $("#s" + i).hidden = i != n); $("#wizBtns").style.display = n == 4 ? "none" : "flex"; $("#back").style.visibility = n == 1 ? "hidden" : "visible"; $("#next").textContent = n == 3 ? "Submit" : "Next";
    if (n == 1) catPick();
    if (n == 3) { drawMap("#pickMap", 1); dupCheck() }
}
async function dupCheck() {
    const request = ++suggestionRequest;
    if (R.latitude === null || R.longitude === null) { $("#dupBox").innerHTML = '<p class="mut">Choose a map location to check nearby reports. You may still submit a separate issue.</p>'; return; }
    $("#dupBox").innerHTML = '<p class="mut" role="status">Checking recent reports in this categoryâ€¦</p>';
    try {
        const response = await fetch("/api/complaints/suggestions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category: R.cat, location: { latitude: R.latitude, longitude: R.longitude } }) });
        const payload = await response.json(); if (!response.ok) throw new Error(payload.error && payload.error.message || "Nearby reports could not be checked.");
        if (request !== suggestionRequest) return;
        const suggestions = payload.suggestions || [];
        if (!suggestions.length) { $("#dupBox").innerHTML = '<p class="mut">No recent open ' + esc(cat(R.cat)[2]) + ' reports found within ' + payload.radiusMeters + ' m. You can continue with a separate report.</p>'; return; }
        let html = '<div class="duplicate-box"><h4>Similar nearby reports</h4><p class="mut">Same category, within ' + payload.radiusMeters + ' m and the previous ' + payload.lookbackDays + ' days. Suggestions never merge reports.</p>';
        suggestions.forEach(item => { const distance = item.distanceMeters < 1000 ? item.distanceMeters + " m" : (item.distanceMeters / 1000).toFixed(1) + " km"; html += '<div class="duplicate-row"><b>' + esc(item.ticketId) + '</b><span>' + esc(item.category.label) + ' · ' + esc(item.status.replaceAll("_", " ")) + '</span><span>About ' + distance + ' away · ' + item.supportCount + ' support</span><button class="btn rust duplicate-support" data-ticket="' + esc(item.ticketId) + '"' + (item.supportedByMe ? ' disabled' : '') + '>' + (item.supportedByMe ? 'Supported' : '+1 Support this issue') + '</button><button class="btn line duplicate-open" data-ticket="' + esc(item.ticketId) + '">View public ticket</button></div>'; });
        $("#dupBox").innerHTML = html + '<p class="mut">Still reporting a separate issue? Continue below; nothing will be merged.</p></div>';
        $$(".duplicate-open").forEach(button => button.onclick = () => trackSavedComplaint(button.dataset.ticket));
        $$(".duplicate-support").forEach(button => button.onclick = async () => {
            button.disabled = true;
            try {
                const response = await fetch(`/api/complaints/${encodeURIComponent(button.dataset.ticket)}/support`, { method: "POST" });
                const payload = await response.json();
                if (!response.ok) throw new Error(payload.error?.message || "Could not support this issue.");
                const existingTicket = payload.ticketId;
                $("#tkId").textContent = existingTicket;
                $("#tkDue").textContent = "You supported an existing public issue. No new report was created.";
                $("#tkPriority").textContent = "";
                $("#tkStatus").textContent = `Status: ${payload.status.replaceAll("_", " ")} · ${payload.supportCount} citizen support`;
                $("#tkGo").onclick = () => trackSavedComplaint(existingTicket);
                mkQR(existingTicket);
                wiz(4);
                $("#stepT").textContent = "Existing issue supported";
                toast("Support added to " + existingTicket);
            } catch (error) { button.disabled = false; toast(error.message); }
        });
    } catch (error) { if (request === suggestionRequest) $("#dupBox").innerHTML = '<p class="form-error" role="alert">' + esc(error.message) + ' You can continue reporting.</p>'; }
}
$("#catPick").addEventListener("click", event => { if (event.target.closest(".cat")) setTimeout(dupCheck, 0); });
$("#manualLocationUse").onclick = () => {
    if (!$("#manualLat").value.trim() || !$("#manualLng").value.trim()) return toast("Enter both latitude and longitude.");
    setReportLocation(Number($("#manualLat").value), Number($("#manualLng").value));
};
function plus(id) { const t = T.find(x => x.id == id); t.plus++; t.ev.push([now(), "Another citizen reported the same issue (+1)"]); toast("Merged into #" + id); openT(id) }
function catPick() {
    $("#catPick").innerHTML = CATS.map(c => {
        const localizedLabel = window.civicI18n ? window.civicI18n.translate(c[2]) : c[2];
        return `<div class="card cat ${c[0] == R.cat ? "on" : ""}" data-c="${c[0]}">${catIcon(c[0])}<span class="cat-label">${localizedLabel}</span></div>`;
    }).join("");
    $$("#catPick .cat").forEach(e => e.onclick = () => { R.cat = e.dataset.c; catPick() });
}
$("#cameraStart").onclick = async () => {
    const startButton = $("#cameraStart"), captureButton = $("#capturePhoto"), video = $("#cameraPreview"), notice = $("#photoNotice");
    startButton.disabled = true; startButton.textContent = "Getting your location…"; notice.textContent = "Location is used to set the report pin. Your browser will ask before sharing it.";
    try {
        const location = await requestDeviceLocation();
        R.latitude = location.latitude; R.longitude = location.longitude;
        $("#manualLat").value = location.latitude.toFixed(6); $("#manualLng").value = location.longitude.toFixed(6);
        const accuracy = Number.isFinite(location.accuracy) ? Math.round(location.accuracy) : null;
        $("#locationStatus").textContent = `Blue dot: current GPS estimate${accuracy !== null ? `; blue circle: reported uncertainty of about ${accuracy} m` : ""}. Orange circle: the 10 km pin adjustment limit. ${accuracy !== null && accuracy > REPORT_PIN_RADIUS_METERS ? "GPS accuracy is too low for a reliable pin; enable precise location on your device." : "Adjust the pin inside the orange circle if needed."}`;
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("Live camera capture requires a secure connection and a supported browser. You can continue and choose a map pin manually.");
        cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        video.srcObject = cameraStream; video.hidden = false; $("#photoPreview").hidden = true;
        captureButton.hidden = false; startButton.hidden = true;
        notice.textContent = "Camera ready. Your report photo will be shown publicly on the map with an approximate location. Avoid faces and private details.";
    } catch (error) {
        stopCameraStream(); notice.textContent = error.message; toast(error.message);
    } finally { startButton.disabled = false; startButton.textContent = tr("📍 Allow location & open camera"); }
};
$("#capturePhoto").onclick = () => {
    const video = $("#cameraPreview"), canvas = document.createElement("canvas");
    if (!video.videoWidth || !video.videoHeight) return toast("The camera is still starting. Try again in a moment.");
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
        if (!blob) return toast("The photo could not be captured. Try again.");
        showReportPhoto(blob, tr("Photo captured. It will be shown publicly on the map with an approximate location. Avoid faces and private details."));
    }, "image/jpeg", .82);
    stopCameraStream();
};
$("#desc").oninput = () => { };
let speechRecognition = null, speechActive = false, speechText = "", speechTimer = 0, speechCountdown = 0;
function stopVoiceInput(message = "Voice input stopped.") {
    speechActive = false; clearTimeout(speechTimer); clearInterval(speechCountdown);
    try { speechRecognition?.stop(); } catch { }
    speechRecognition = null;
    const button = $("#mic"), status = $("#voiceStatus");
    button.textContent = "🎤 Start voice input"; button.setAttribute("aria-pressed", "false");
    $("#voiceContinue").hidden = true; status.hidden = false; status.textContent = message;
}
function voiceTimerReset() {
    clearTimeout(speechTimer); clearInterval(speechCountdown); $("#voiceContinue").hidden = true;
    $("#voiceStatus").textContent = "Listening. Press Stop voice input when you are finished.";
    speechTimer = setTimeout(() => {
        let seconds = 5; const continueButton = $("#voiceContinue"), status = $("#voiceStatus");
        continueButton.hidden = false; status.textContent = `Voice input will stop in ${seconds} seconds. Press Continue speaking to keep going.`;
        speechCountdown = setInterval(() => {
            seconds -= 1;
            if (seconds <= 0) stopVoiceInput("Voice input stopped after the time limit.");
            else status.textContent = `Voice input will stop in ${seconds} seconds. Press Continue speaking to keep going.`;
        }, 1000);
    }, 55000);
}
$("#mic").onclick = () => {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) { $("#voiceStatus").hidden = false; $("#voiceStatus").textContent = "Voice input is not supported in this browser. Type your description instead."; return; }
    if (speechActive) return stopVoiceInput("Voice input stopped. You can edit the text or start again.");
    speechRecognition = new Speech(); speechRecognition.continuous = true; speechRecognition.interimResults = true;
    speechRecognition.lang = ({ hi: "hi-IN", pa: "pa-IN" })[window.CIVIC_LANGUAGE] || "en-IN";
    speechText = ""; speechActive = true;
    const button = $("#mic"), status = $("#voiceStatus"); button.textContent = "■ Stop voice input"; button.setAttribute("aria-pressed", "true"); status.hidden = false;
    speechRecognition.onresult = event => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const text = event.results[i][0].transcript;
            if (event.results[i].isFinal) speechText += text + " "; else interim += text;
        }
        $("#desc").value = (speechText + interim).trim(); voiceTimerReset();
    };
    speechRecognition.onerror = event => { if (event.error !== "no-speech" && event.error !== "aborted") stopVoiceInput("Voice input error: " + event.error + ". You can type your description or try again."); };
    speechRecognition.onend = () => { if (speechActive) { try { speechRecognition.start(); } catch { } } };
    try { speechRecognition.start(); voiceTimerReset(); } catch { stopVoiceInput("Could not start voice input. Check microphone permission and try again."); }
};
$("#voiceContinue").onclick = () => { if (!speechActive) return; voiceTimerReset(); try { speechRecognition?.start(); } catch { } };
$("#back").onclick = () => wiz(R.step - 1);
let savingComplaint = false;
let pendingReportPhotoTicket = null;
$("#retryReportPhoto").onclick = async event => {
    const button = event.currentTarget, ticketId = pendingReportPhotoTicket;
    if (!ticketId || !reportPhoto) return;
    button.disabled = true;
    try {
        const form = new FormData(); form.append("file", reportPhoto, "report-photo.jpg");
        const response = await fetch(`/api/complaints/${encodeURIComponent(ticketId)}/photo`, { method: "POST", body: form });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || "Photo upload failed.");
        pendingReportPhotoTicket = null;
        if (reportPhotoUrl) URL.revokeObjectURL(reportPhotoUrl);
        reportPhoto = null; reportPhotoUrl = null;
        $("#photoPreview").removeAttribute("src"); $("#photoPreview").hidden = true;
        $("#tkStatus").textContent = "Status: assigned · Report photo attached and shown on the public map.";
        button.hidden = true;
        refreshSavedMaps();
        toast("Report photo attached");
    } catch (error) {
        $("#tkStatus").textContent = `Report saved, but the photo could not be attached: ${error.message}`;
        toast(error.message);
    } finally { button.disabled = false; }
};
$("#next").onclick = async () => {
    if (savingComplaint) return;
    if (R.step === 1) {
        wiz(2);
        return;
    }
    if (R.step === 2) {
        const nextButton = $("#next");
        if (!reportPhoto) { $("#photoNotice").textContent = "Take a photo with your camera before continuing."; $("#cameraStart").focus(); return; }
        nextButton.disabled = true; nextButton.textContent = "Checking report…";
        try {
            const form = new FormData(); form.append("file", reportPhoto, "report-photo.jpg");
            const params = new URLSearchParams({ title: $("#title").value.trim(), description: $("#desc").value.trim(), category: cat(R.cat)[2] });
            const response = await fetch(`/api/complaints/validate-content?${params}`, { method: "POST", body: form });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                const error = new Error(data.error?.message || "Could not review this report. Try again.");
                error.code = data.error?.code;
                throw error;
            }
            await reportReviewPopup(true, data.reviewPending
                ? data.message || "Automated review is unavailable. Required fields and the image format passed; your department can review the report."
                : "The selected category, description, and photo appear relevant.");
            wiz(3);
        } catch (error) {
            const message = error.code === "CONTENT_REVIEW_UNAVAILABLE"
                ? error.message
                : error.message + " Change the photo or report details, then try again.";
            await reportReviewPopup(false, message);
        } finally { nextButton.disabled = false; nextButton.textContent = "Next"; }
        return;
    }
    if (R.step == 3 && (R.latitude === null || R.longitude === null)) return toast("Allow location access to set the issue pin before continuing.");
    if (R.step === 3 && !reportPhoto) {
        $("#formError").textContent = "A photo is required before you can submit this report.";
        toast("Take a photo with your camera before submitting.");
        return;
    }
    if (R.step < 3) return wiz(R.step + 1);

    const submitButton = $("#next");
    const formError = $("#formError");
    savingComplaint = true;
    submitButton.disabled = true;
    submitButton.textContent = "Savingâ€¦";
    formError.textContent = "";
    try {
        const reportTitle = $("#title").value.trim();
        const reportDescription = $("#desc").value.trim();
        const response = await fetch("/api/complaints", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                title: reportTitle,
                description: reportDescription,
                category: R.cat,
                language: window.CIVIC_LANGUAGE || "en",
                location: { latitude: R.latitude, longitude: R.longitude }
            })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || "The complaint could not be saved.");
        if (!payload.complaint?.ticketId) throw new Error("The server response did not include a ticket ID.");

        const complaint = payload.complaint;
        pendingReportPhotoTicket = complaint.ticketId;
        if (complaint.priority) {
            const priority = complaint.priority;
            $("#tkPriority").innerHTML = `<strong><span>${esc(tr("Suggested priority"))}</span>: <span>${esc(priorityLabel(priority.level))}</span></strong> · <span>${esc(prioritySourceLabel(priority.source))}</span><br><span>${esc(priority.reason || "")}</span>`;
        } else {
            $("#tkPriority").textContent = "";
        }
        let photoMessage = "";
        let photoAttached = false;
        if (reportPhoto) {
            try {
                const photoForm = new FormData(); photoForm.append("file", reportPhoto, "report-photo.jpg");
                const photoResponse = await fetch(`/api/complaints/${encodeURIComponent(complaint.ticketId)}/photo`, { method: "POST", body: photoForm });
                const photoPayload = await photoResponse.json().catch(() => ({}));
                if (!photoResponse.ok) throw new Error(photoPayload.error?.message || "Photo upload failed.");
                photoMessage = "Live report photo attached and shown on the public map.";
                photoAttached = true;
                pendingReportPhotoTicket = null;
            } catch (error) { photoMessage = `Report saved, but the photo could not be attached: ${error.message}`; }
        }
        $("#tkId").textContent = complaint.ticketId;
        const linkedDepartments = (complaint.departmentInvolvements || []).map(item => item.department.name);
        $("#tkDue").textContent = `Assigned to ${complaint.department.name}` + (linkedDepartments.length ? ` · Also referred to ${linkedDepartments.join(", ")}` : "") + ` · Due ${new Date(complaint.dueAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}`;
        $("#tkStatus").textContent = `Status: ${publicStatusName(complaint.status)}` + (photoMessage ? ` · ${photoMessage}` : "");
        $("#retryReportPhoto").hidden = !reportPhoto || photoAttached;
        $("#tkGo").onclick = () => trackSavedComplaint(complaint.ticketId);
        mkQR(complaint.ticketId);
        if (photoAttached) {
            if (reportPhotoUrl) URL.revokeObjectURL(reportPhotoUrl);
            reportPhoto = null; reportPhotoUrl = null; $("#photoPreview").removeAttribute("src"); $("#photoPreview").hidden = true;
        }
        $("#cameraStart").hidden = false; $("#cameraStart").textContent = tr("📍 Allow location & open camera"); $("#capturePhoto").hidden = true; $("#photoNotice").textContent = tr("Your report photo will be shown publicly on the map with an approximate location. Avoid faces and private details.");
        R = { step: 1, cat: "roads", latitude: null, longitude: null };
        if (selectedMarker && maps.pick) maps.pick.removeLayer(selectedMarker);
        selectedMarker = null;
        $("#title").value = "";
        $("#desc").value = "";
        wiz(4);
        toast("Complaint saved");
        refreshSavedMaps();
        notify(`âœ… ${complaint.ticketId} saved · assigned to ${complaint.department.name}`, complaint.ticketId);
    } catch (error) {
        formError.textContent = error.message.includes("Failed to fetch")
            ? "The complaint service is unavailable. Check that the server and database are running, then try again."
            : error.message;
        formError.scrollIntoView({ behavior: "smooth", block: "center" });
    } finally {
        savingComplaint = false;
        submitButton.disabled = false;
        submitButton.textContent = "Submit";
    }
};
/* TRACK */
let cur = null; function openT(id) { go("track"); $("#tid").value = id; showT(id) }
function showT(id, quiet) {
    currentSavedComplaintForShare = null;
    const t = T.find(x => x.id == id); cur = id; if (!t) return $("#tview").innerHTML = '<p class="card" style="max-width:640px;margin:14px auto">Ticket not found.</p>';
    const pend = t.st < 3 ? `<div class="pend">${t.lv < 3 ? "Escalation if overdue" : "Public critical flag"}</div><div class="pend">Resolved + proof</div>` : "";
    $("#tview").innerHTML = `<p class="mut">Illustrative browser-only demo ticket; this record is not saved in PostgreSQL.</p><div class="card" style="margin-top:14px"><div class="row" style="justify-content:space-between"><h3 style="margin:0">#${t.id} · ${cat(t.c)[1]} ${t.title} · Ward ${t.ward}</h3><div>${stTag(t)} <b>${dueTxt(t)}</b></div></div></div>
 <div class="two" style="margin-top:14px"><div class="card"><h3>Timeline</h3><div class="tl">${t.ev.map(e => `<div class="${e[1].includes("âš ï¸") ? "bad" : ""}"><b>${e[1]}</b><br><span class="mut">${new Date(e[0]).toLocaleString("en-IN", { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })}</span></div>`).join("")}${pend}</div></div>
 <div class="card"><h3>Responsible officer</h3><p><b>${LV[t.lv]}</b> · ${cat(t.c)[3]}</p><h3>Escalation ladder</h3><div class="lad">${LV.map((l, i) => `<span class="${i == t.lv && t.st < 3 ? "on" : i < t.lv || t.st >= 3 ? "done" : ""}">L${i}</span>`).join("")}</div><p class="mut">Now: ${LV[t.lv]} · next: ${LV[t.lv + 1] || "Public flag"}</p><h3>Photos</h3><div class="row" style="flex-wrap:nowrap"><div style="flex:1">${ph(t.c, 0)}</div><div style="flex:1">${t.st >= 3 ? ph(t.c, 1) : '<div class="mut" style="height:100%;min-height:80px;border-radius:10px;background:var(--line);display:grid;place-items:center">After: pending</div>'}</div></div>
 ${t.st >= 3 && !t.ok ? `<h3>Is this fixed?</h3><div class="row"><button class="btn grn" onclick="confirmT(${t.id})">Yes, confirm</button><button class="btn rust" onclick="reopen(${t.id})">Reopen</button></div>` : t.ok ? "<p>âœ… Closed â€” thank you!</p>" : ""}</div></div>`
}
let currentSavedComplaintForShare = null;
function renderSavedComplaint(complaint) {
    currentSavedComplaintForShare = complaint;
    cur = null;
    const status = ({ assigned: "Received by department", in_progress: "Department work underway", supervisor_review: "Supervisor reviewing completed work", reopened: "Reopened for follow-up", resolution_pending_confirmation: "Resolution ready for your review", closed: "Closed" })[complaint.status] || "Registered";
    const checklistItems = [
        ["officer_acknowledged", "Officer acknowledged"],
        ["inspection_progress", "Inspection progress"],
        ["complaint_delay_reason", "Complaint delay reason"],
        ["complaint_transfer_reason", "Complaint transfer reason"]
    ];
    const checklist = checklistItems.map(([eventType, label]) => {
        const update = [...(complaint.events || [])].reverse().find(event => event.eventType === eventType);
        return `<li class="citizen-checklist-item ${update ? "is-recorded" : ""}"><span aria-hidden="true">${update ? "✓" : "○"}</span><div><b>${label}</b><p>${update ? esc(update.note || "Update recorded") : "No update recorded yet"}</p>${update ? `<small>${esc(new Date(update.createdAt).toLocaleString("en-IN"))}</small>` : ""}</div></li>`;
    }).join("");
    const events = complaint.events.map(event => {
        const eventText = priorityEventMarkup(event.note) || esc(event.note || event.eventType.replaceAll("_", " "));
        return `<div><b>${eventText}</b><br><span class="mut">${new Date(event.createdAt).toLocaleString("en-IN")}</span><br><span class="mut">${esc(event.previousStatus ? `${publicStatusName(event.previousStatus)} â†’ ` : "")}${esc(event.newStatus ? publicStatusName(event.newStatus) : "")}</span></div>`;
    }).join("");
    const location = complaint.location?.latitude != null
        ? "Geographic location saved"
        : !complaint.location || complaint.location.mapX === null
            ? "No location pin saved"
            : `Illustrative map position (${Math.round(complaint.location.mapX)}, ${Math.round(complaint.location.mapY)})`;
    const gps = complaint.location?.latitude == null
        ? ""
        : `<p class="mut">GPS: ${esc(complaint.location.latitude)}, ${esc(complaint.location.longitude)}</p>`;

    const description = complaint.description ? `<p>${esc(complaint.description)}</p>` : "";
    const due = complaint.dueAt ? `<p><b>Target deadline:</b> ${new Date(complaint.dueAt).toLocaleString("en-IN")} <span class="mut">(demonstration SLA)</span></p>` : "";
    const priority = complaint.priority ? `<section class="saved-priority"><b><span>${esc(tr("Suggested priority"))}</span>: <span>${esc(priorityLabel(complaint.priority.level))}</span></b><span class="mut"> · <span>${esc(prioritySourceLabel(complaint.priority.source))}</span></span><p class="mut">${esc(complaint.priority.reason || "")}</p></section>` : "";
    const displayTitle = complaint.title || "Private complaint details";
    const state = complaint.isEscalated ? '<p class="od">SLA escalation recorded. Workflow status remains unchanged.</p>' : complaint.isOverdue ? '<p class="od">This complaint is overdue and awaiting department action.</p>' : '';
    const demoNotice = complaint.isDemo ? `<p class="public-demo-label">${esc(tr("Seeded demonstration scenario; not a real municipal complaint."))}</p>` : "";
    const evidenceFiles = Array.isArray(complaint.evidence) ? complaint.evidence : [];
    const renderCitizenPhotoSection = (kind, title, missingText) => {
        const files = evidenceFiles.filter(item => item.kind === kind);
        const publicReportPhoto = kind === "report" && complaint.reportPhotoUrl
            ? '<span class="evidence-photo-wrap"><img class="evidence-thumb" src="' + esc(API_BASE + complaint.reportPhotoUrl) + '" alt="' + esc(title) + '" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="mut evidence-load-error" hidden>Photo could not be loaded.</span></span>'
            : "";
        const photos = publicReportPhoto || files.map(item => {
            const url = evidenceApiUrl(item.id);
            return `<span class="evidence-photo-wrap"><img class="evidence-thumb" src="${esc(url)}" crossorigin="use-credentials" alt="${esc(title)}" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="mut evidence-load-error" hidden>Photo could not be loaded.</span></span>`;
        }).join("");
        return `<section class="evidence-photo-section"><h4>${esc(title)}</h4>${photos ? `<div class="evidence-gallery">${photos}</div>` : `<p class="mut">${esc(missingText)}</p>`}</section>`;
    };
    const evidence = renderCitizenPhotoSection("report", "Report photo", "Report photo is not attached yet.") +
        renderCitizenPhotoSection("resolution", "Resolution evidence", "Resolution evidence photo is not attached yet.");
    const additionalWork = Array.isArray(complaint.departmentInvolvements) ? complaint.departmentInvolvements : [];
    const involvementLabels = { requested: "Awaiting department acceptance", accepted: "Accepted by department", assigned: "Assigned to officer", in_progress: "Work underway", supervisor_review: "Supervisor reviewing work", closed: "Completed", declined: "Not accepted" };
    const involvementSection = additionalWork.length ? '<section class="department-involvements"><h3>Additional department work</h3><p class="mut">These teams are handling related work under this ticket.</p>' +
        additionalWork.map(item => '<article class="department-involvement-card"><div class="row" style="justify-content:space-between"><strong>' + esc(item.department.name) + ' · ' + esc(item.category.label) + '</strong><span class="tag s0">' + esc(involvementLabels[item.status] || item.status) + '</span></div><p>' + esc(item.reason) + '</p><p class="mut">Target deadline: ' + esc(new Date(item.dueAt).toLocaleString("en-IN")) + '</p>' +
            (item.events?.length ? '<ol class="department-involvement-timeline">' + item.events.map(event => '<li><b>' + esc(event.note) + '</b><small>' + esc(new Date(event.createdAt).toLocaleString("en-IN")) + '</small></li>').join("") + '</ol>' : '') + '</article>').join("") + '</section>' : '';
    const otherWorkOpen = additionalWork.some(item => !["closed", "declined"].includes(item.status));
    const responseControls = complaint.viewerIsOwner && complaint.status === "resolution_pending_confirmation" ? `<div class="row"><button class="btn grn" onclick="respondToResolution('${esc(complaint.ticketId)}','confirm')" ${otherWorkOpen ? "disabled" : ""}>Confirm resolution</button><button class="btn rust" onclick="respondToResolution('${esc(complaint.ticketId)}','reject')">Reject and reopen</button></div><p class="mut">${otherWorkOpen ? "The overall report can be confirmed after each additional department finishes its work." : "Review the department evidence before responding."}</p>` : complaint.viewerIsOwner && complaint.status === "closed" ? '<p>âœ… You confirmed this resolution.</p>' : '';
    const legalDocumentControls = complaint.viewerIsOwner ? `<section class="case-document-card" aria-labelledby="caseDocumentTitle">
        <div><p class="eyebrow">CITIZEN CASE RECORD</p><h3 id="caseDocumentTitle">Download the case timeline</h3>
        <p class="mut">Prepare a reviewable record of this report and its workflow. Choose whether to include exact GPS and photo evidence, then print or save as PDF. It is not an official filing or legal advice.</p></div>
        <button type="button" class="btn line" data-case-document="${esc(complaint.ticketId)}">Prepare case record</button>
    </section>` : "";
    $("#tview").innerHTML = `<div class="card" style="margin-top:14px"><div class="row" style="justify-content:space-between"><h3 style="margin:0">${esc(complaint.ticketId)} · ${esc(displayTitle)}</h3><span class="tag s0">${esc(status)}</span></div>${state}${legalDocumentControls}${demoNotice}${description}<p><b>Category:</b> ${esc(complaint.category.label)} · <b>Department:</b> ${esc(complaint.department.name)}</p>${due}${priority}<p class="mut">${esc(location)}</p>${gps}<p class="mut">Created ${new Date(complaint.createdAt).toLocaleString("en-IN")}</p><section class="citizen-checklist"><h3>Department progress checklist</h3><ul>${checklist}</ul></section>${involvementSection}<h3>Report photos and resolution evidence</h3>${evidence}${responseControls}</div><div class="two" style="margin-top:14px"><div class="card"><h3>Saved activity history</h3><div class="tl">${events || '<p class="mut">No events recorded.</p>'}</div></div><div class="card"><h3>What happens next?</h3><p class="mut">${complaint.status === 'resolution_pending_confirmation' ? 'Review the attached evidence and confirm the work, or reject it to reopen the report.' : complaint.status === 'closed' ? 'This complaint is closed.' : 'The assigned department will update this saved complaint through its progress checklist.'}</p></div></div>`;
}

let pendingCaseDocument = null;
const caseDocumentOptionsDialog = $("#caseDocumentOptionsDialog");
function openCaseDocumentOptions(complaint) {
    if (!complaint?.viewerIsOwner || !caseDocumentOptionsDialog) return;
    pendingCaseDocument = complaint;
    $("#caseDocumentIncludeLocation").checked = false;
    $("#caseDocumentIncludeEvidence").checked = false;
    caseDocumentOptionsDialog.showModal();
}
$("#caseDocumentOptionsClose").onclick = () => caseDocumentOptionsDialog.close();
$("#caseDocumentOptionsCancel").onclick = () => caseDocumentOptionsDialog.close();
$("#caseDocumentOptionsPrepare").onclick = () => {
    if (!pendingCaseDocument) return;
    const complaint = pendingCaseDocument;
    const options = {
        includeExactLocation: $("#caseDocumentIncludeLocation").checked,
        includeEvidence: $("#caseDocumentIncludeEvidence").checked
    };
    caseDocumentOptionsDialog.close();
    pendingCaseDocument = null;
    openCitizenCaseDocument(complaint, options);
};
caseDocumentOptionsDialog.addEventListener("close", () => { pendingCaseDocument = null; });

function openCitizenCaseDocument(complaint, options = {}) {
    if (!complaint?.viewerIsOwner) return;
    const docWindow = window.open("", "_blank");
    if (!docWindow) { toast("Allow pop-ups for this site to prepare the case document."); return; }
    const fmtDate = value => value ? new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Not recorded";
    const reportLocation = options.includeExactLocation && complaint.location?.latitude != null && complaint.location?.longitude != null
        ? Number(complaint.location.latitude).toFixed(6) + ", " + Number(complaint.location.longitude).toFixed(6)
        : "Exact GPS omitted. See the public ticket page for its approximate map location.";
    const timeline = (complaint.events || []).filter(event => event.eventType !== "note_added").map(event =>
        `<li><strong>${esc(event.eventType?.replaceAll("_", " ") || "Update")}</strong><time>${esc(fmtDate(event.createdAt))}</time><p>${esc(event.note || "No additional note recorded.")}</p>${event.previousStatus || event.newStatus ? `<small>${esc(event.previousStatus?.replaceAll("_", " ") || "")} ${event.previousStatus && event.newStatus ? "→" : ""} ${esc(event.newStatus?.replaceAll("_", " ") || "")}</small>` : ""}</li>`
    ).join("") || "<li>No workflow events are recorded.</li>";
    const evidence = options.includeEvidence ? ((complaint.evidence || []).map(item => {
        const label = item.kind === "report" ? "Citizen report photo" : "Department resolution evidence";
        const src = evidenceApiUrl(item.id);
        return "<figure><img src=\"" + esc(src) + "\" crossorigin=\"use-credentials\" alt=\"" + esc(label) + "\"><figcaption><strong>" + esc(label) + "</strong> · saved " + esc(fmtDate(item.createdAt)) + "</figcaption></figure>";
    }).join("") || "<p>No report or resolution photos are attached to this record.</p>")
        : "<p>Photo evidence was omitted by the citizen when preparing this record.</p>";
    const publicLink = new URL(`/?ticket=${encodeURIComponent(complaint.ticketId)}`, location.origin).href;
    let locationLink = "";
    if (options.includeExactLocation && complaint.location?.latitude != null && complaint.location?.longitude != null) {
        const mapUrl = new URL("https://www.openstreetmap.org/");
        mapUrl.searchParams.set("mlat", complaint.location.latitude);
        mapUrl.searchParams.set("mlon", complaint.location.longitude);
        mapUrl.hash = "map=17/" + complaint.location.latitude + "/" + complaint.location.longitude;
        locationLink = mapUrl.href;
    }
    const demo = complaint.isDemo ? `<aside class="demo">DEMONSTRATION RECORD — this ticket is seeded sample data, not a real municipal complaint.</aside>` : "";
    const priority = complaint.priority ? `<p><b>Automated priority suggestion:</b> ${esc(priorityLabel(complaint.priority.level))} (${esc(prioritySourceLabel(complaint.priority.source))})</p><p>${esc(complaint.priority.reason || "")}</p>` : "";
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Case record · ${esc(complaint.ticketId)}</title><style>
        *{box-sizing:border-box}body{margin:0;background:#eef2f6;color:#192632;font:15px/1.55 Arial,sans-serif}.toolbar{position:sticky;top:0;padding:12px;text-align:center;background:#101a24;color:#fff}.toolbar button{padding:10px 18px;border:0;border-radius:8px;background:#f19a5b;color:#111;font-weight:700;cursor:pointer}.sheet{max-width:850px;margin:24px auto;padding:42px;background:#fff;box-shadow:0 8px 30px #18263420}.brand{font-size:13px;letter-spacing:.12em;color:#9a5424;font-weight:bold}.title{margin:4px 0 0;font-size:30px}.sub{color:#536372;margin-top:0}.demo{margin:20px 0;padding:12px;border:2px solid #a33228;background:#fff1ef;color:#7e201a;font-weight:bold}.section{margin-top:28px;padding-top:18px;border-top:1px solid #d8e0e7}.facts{display:grid;grid-template-columns:1fr 1fr;gap:12px}.fact{padding:10px;background:#f4f7fa;border-radius:7px;overflow-wrap:anywhere}.fact small{display:block;color:#62717e}.description{white-space:pre-wrap}.signatures{display:grid;grid-template-columns:1fr 1fr;gap:30px;margin-top:32px}.line{border-bottom:1px solid #596775;min-height:42px}.event-list{padding-left:22px}.event-list li{margin:0 0 16px}.event-list time{float:right;color:#5c6c79;font-size:12px}.event-list p{margin:3px 0}.photos{display:grid;grid-template-columns:1fr 1fr;gap:16px}.photos figure{margin:0;padding:10px;border:1px solid #d8e0e7;break-inside:avoid}.photos img{width:100%;max-height:420px;object-fit:contain;background:#e8edf2}.photos figcaption{font-size:12px;margin-top:7px}.footer{margin-top:35px;color:#62717e;font-size:11px}@media(max-width:650px){.sheet{margin:0;padding:22px}.facts,.photos,.signatures{grid-template-columns:1fr}.event-list time{float:none;display:block}}@media print{body{background:#fff}.toolbar{display:none}.sheet{max-width:none;margin:0;padding:0;box-shadow:none}.section{break-inside:avoid}.photos figure{break-inside:avoid}a{color:inherit;text-decoration:none}}
        </style></head><body><div class="toolbar"><button onclick="window.print()">Print / Save as PDF</button> <span>Use your browser’s print dialog and choose “Save as PDF”.</span></div><main class="sheet"><div class="brand">CIVICTRACK · CITIZEN-PREPARED RECORD</div><h1 class="title">Civic issue report and evidence summary</h1><p class="sub">Generated ${esc(fmtDate(new Date().toISOString()))} · Ticket ${esc(complaint.ticketId)}</p>${demo}
        <section class="section"><h2>Report details</h2><div class="facts"><div class="fact"><small>Ticket ID</small><b>${esc(complaint.ticketId)}</b></div><div class="fact"><small>Current status</small><b>${esc(publicStatusName(complaint.status))}</b></div><div class="fact"><small>Issue title</small><b>${esc(complaint.title || "Not provided")}</b></div><div class="fact"><small>Category</small><b>${esc(complaint.category?.label || "Not recorded")}</b></div><div class="fact"><small>Assigned department</small><b>${esc(complaint.department?.name || "Not recorded")}</b></div><div class="fact"><small>Report submitted</small><b>${esc(fmtDate(complaint.createdAt))}</b></div><div class="fact"><small>Target deadline</small><b>${esc(fmtDate(complaint.dueAt))}</b></div><div class="fact"><small>Reported location</small><b>${esc(reportLocation)}</b>${locationLink ? `<a href="${locationLink}">View approximate map position</a>` : ""}</div></div><h3>Citizen description</h3><p class="description">${esc(complaint.description || "No description was provided.")}</p>${priority}<p><b>Public ticket page:</b> <a href="${esc(publicLink)}">${esc(publicLink)}</a></p></section>
        <section class="section"><h2>Recorded timeline</h2><ol class="event-list">${timeline}</ol></section><section class="section"><h2>Attached evidence</h2>${evidence}</section>
        <section class="section"><h2>Citizen completion</h2><p>Complete or correct these details as needed before submitting this record to another person or authority.</p><div class="signatures"><div><small>Citizen name</small><div class="line"></div></div><div><small>Contact details</small><div class="line"></div></div><div><small>Additional statement / corrections</small><div class="line"></div><div class="line"></div></div><div><small>Date and signature</small><div class="line"></div></div></div></section>
        <p class="footer">This document is generated from the saved CivicTrack record for the citizen’s review. It is not a court document, legal notice, affidavit, or proof that an authority received or accepted a filing. Verify the details and seek qualified legal advice about any action you choose to take.</p></main></body></html>`;
    docWindow.document.open(); docWindow.document.write(html); docWindow.document.close();
}

$("#tview").addEventListener("click", event => {
    const caseDocumentButton = event.target.closest("[data-case-document]");
    if (caseDocumentButton && currentSavedComplaintForShare?.ticketId === caseDocumentButton.dataset.caseDocument) { openCaseDocumentOptions(currentSavedComplaintForShare); return; }
});async function respondToResolution(ticketId, decision) {
    const promptNote = decision === "reject" ? window.prompt("What remains unresolved? (optional)") : "";
    if (decision === "reject" && promptNote === null) return;
    try {
        const response = await fetch(`/api/complaints/${encodeURIComponent(ticketId)}/confirmation`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, note: promptNote || "" }) });
        const payload = await response.json(); if (!response.ok) throw new Error(payload.error?.message || "Could not save your response.");
        toast(decision === "confirm" ? "Resolution confirmed. Complaint closed." : "Complaint reopened for more work."); await trackTicket(ticketId);
    } catch (error) { toast(error.message); }
}
async function trackTicket(ticketId = $("#tid").value.trim()) {
    const requestedId = String(ticketId || "").trim();
    $("#tid").value = requestedId;
    if (!requestedId) {
        $("#tview").innerHTML = '<p class="card" style="max-width:640px;margin:14px auto">Enter a ticket ID to track a complaint.</p>';
        return;
    }
    currentSavedComplaintForShare = null;

    const demo = T.find(t => String(t.id) === requestedId);
    if (demo) return showT(demo.id);
    $("#tview").innerHTML = '<p class="card" style="max-width:640px;margin:14px auto">Loading saved complaintâ€¦</p>';

    try {
        const response = await fetch(`/api/complaints/${encodeURIComponent(requestedId)}`);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || "The complaint could not be loaded.");
        renderSavedComplaint(payload.complaint);
    } catch (error) {
        $("#tview").innerHTML = `<p class="card" style="max-width:640px;margin:14px auto" role="alert">${esc(error.message.includes("Failed to fetch") ? "The complaint service is unavailable. Check that the server and database are running." : error.message)}</p>`;
    }
}
function trackSavedComplaint(ticketId) { cur = null; go("track"); return trackTicket(ticketId) }
$("#tgo").onclick = () => trackTicket();
$("#tid").onkeydown = e => { if (e.key === "Enter") trackTicket() };
$("#try")?.addEventListener("click", e => { e.preventDefault(); openT(48872); });
const confirmT = id => { const t = T.find(x => x.id == id); t.ok = 1; t.ev.push([now(), "Citizen confirmed â€” closed"]); showT(id); conf(); toast("Ticket closed") };
const reopen = id => { const t = T.find(x => x.id == id); t.st = 1; t.lv = 0; t.dl = now() + 24 * H; t.ev.push([now(), "ðŸ” Citizen reopened â€” back in progress"]); showT(id); toast("Reopened") };
/* WARDS */
async function mine() {
    $("#mine").innerHTML = '<div class="card">Loading your saved reportsâ€¦</div>';
    try {
        const response = await fetch("/api/complaints/mine"); const payload = await response.json();
        if (!response.ok) throw new Error(payload.error?.message || "Could not load your reports.");
        const complaints = payload.complaints || [];
        $("#mine").innerHTML = complaints.length ? complaints.map(c => {
            const photoUrl = c.photoUrl ? `${API_BASE}${c.photoUrl}` : null;
            const photo = photoUrl
                ? `<img class="evidence-thumb" data-mine-photo src="${esc(photoUrl)}" alt="Uploaded photo for ${esc(c.category.label)} report" loading="lazy">`
                : '<div class="evidence-thumb" role="img" aria-label="No report photo uploaded">No report photo uploaded</div>';
            const photoUpload = c.status === "assigned"
                ? `<label class="btn line" style="display:inline-flex;align-items:center;cursor:pointer">Add/replace photo<input type="file" accept="image/jpeg,image/png,image/webp" data-mine-photo-upload="${esc(c.ticketId)}" style="display:none"></label>`
                : "";
            return `<div class="card" style="margin-bottom:12px"><div class="row" style="justify-content:space-between"><b>${esc(c.ticketId)} · ${esc(c.title)}</b><span>${esc(c.status.replaceAll("_", " "))}</span></div>${photo}<p class="mut">${esc(c.category.label)} · ${esc(c.department.name)}</p>${photoUpload}<button class="btn line" onclick="trackSavedComplaint('${esc(c.ticketId)}')">View status</button>${c.status === "assigned" ? `<textarea data-report-description hidden maxlength="2000" rows="3">${esc(c.description || "")}</textarea><button class="btn line" type="button" data-edit-report="${esc(c.ticketId)}">Edit description</button>` : ""}<button class="btn line" type="button" data-delete-report="${esc(c.ticketId)}">Delete report</button></div>`;
        }).join("") : '<div class="card" style="text-align:center;padding:40px"><div style="font-size:46px">ðŸ“­</div><p class="mut">No reports yet.</p><button class="btn rust" onclick="go(\'report\')">Report a problem</button></div>';
        $("#mine").querySelectorAll("[data-mine-photo]").forEach(image => image.addEventListener("error", () => {
            const fallback = document.createElement("div");
            fallback.className = "evidence-thumb"; fallback.setAttribute("role", "img"); fallback.textContent = "Report photo unavailable";
            image.replaceWith(fallback);
        }, { once: true }));
    } catch (error) { $("#mine").innerHTML = `<p class="card" role="alert">${esc(error.message)}</p>`; }
}

$("#mine").addEventListener("click", async event => {
    const edit = event.target.closest("[data-edit-report]");
    const remove = event.target.closest("[data-delete-report]");
    if (edit) {
        const ticketId = edit.dataset.editReport;
        const card = edit.closest(".card");
        const input = card.querySelector("[data-report-description]");
        if (input.hidden) { input.hidden = false; edit.textContent = "Save description"; return; }
        const description = input.value;
        try {
            const response = await fetch(`/api/complaints/${encodeURIComponent(ticketId)}/description`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ description }) });
            const payload = await response.json().catch(() => ({})); if (!response.ok) throw new Error(payload.error?.message || "Description could not be updated.");
            toast("Report description updated"); mine();
        } catch (error) { toast(error.message); }
    }
    if (remove) {
        const ticketId = remove.dataset.deleteReport;
        if (!confirm(`Delete report ${ticketId}? It will be removed from active report views, including the department queue.`)) return;
        try {
            const response = await fetch(`/api/complaints/${encodeURIComponent(ticketId)}`, { method: "DELETE" });
            const payload = await response.json().catch(() => ({})); if (!response.ok) throw new Error(payload.error?.message || "Report could not be deleted.");
            toast("Report deleted"); mine();
        } catch (error) { toast(error.message); }
    }
});
$("#mine").addEventListener("change", async event => {
    const input = event.target.closest("[data-mine-photo-upload]");
    const file = input?.files?.[0];
    if (!input || !file) return;
    input.disabled = true;
    try {
        const form = new FormData(); form.append("file", file, file.name);
        const response = await fetch(`/api/complaints/${encodeURIComponent(input.dataset.minePhotoUpload)}/photo`, { method: "POST", body: form });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || "Report photo could not be uploaded.");
        toast("Report photo saved");
        await mine();
    } catch (error) {
        input.disabled = false; input.value = "";
        toast(error.message);
    }
});

function profile() {
    if (currentUser?.role !== "citizen") return;
    $("#profileName").textContent = currentUser.name || "—";
    $("#profileEmail").textContent = currentUser.email || "—";
    $("#profileRole").textContent = "Citizen";
    $("#profileDisplayName").textContent = currentUser.name || "Citizen";
    $("#profileAvatar").textContent = commentInitials(currentUser.name);
    loadProfileStats();
}
async function loadProfileStats() {
    try {
        const response = await fetch("/api/complaints/mine/stats");
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || "Profile stats could not be loaded.");
        for (const [key, value] of Object.entries(payload.stats || {})) {
            const node = document.querySelector(`[data-profile-stat="${key}"]`); if (node) node.textContent = String(value);
        }
    } catch (error) { const stats = $("#profileStats"); if (stats) stats.setAttribute("aria-label", error.message); }
}
$("#profileReports").onclick = () => go("mine");

const LUDHIANA_CENTER = [30.91204, 75.85379];
const LUDHIANA_WARD_SPLIT_LATITUDE = 30.91204;
const LUDHIANA_WARD_SPLIT_LONGITUDE = 75.85065;
const LUDHIANA_WARDS = [
    { key: "north_west", name: "North-West Ward", color: "#38bdf8" },
    { key: "north_east", name: "North-East Ward", color: "#14b8a6" },
    { key: "south_west", name: "South-West Ward", color: "#f59e0b" },
    { key: "south_east", name: "South-East Ward", color: "#a78bfa" }
];
let ludhianaBoundaryPromise = null;
async function loadLudhianaBoundary() {
    if (!ludhianaBoundaryPromise) ludhianaBoundaryPromise = fetch("/images/ludhiana-boundary.json", { cache: "no-cache" }).then(async response => {
        if (!response.ok) throw new Error("The Ludhiana boundary could not be loaded.");
        const feature = await response.json();
        const ring = feature?.geometry?.coordinates?.[0];
        if (!Array.isArray(ring) || ring.length < 4) throw new Error("The Ludhiana boundary data is incomplete.");
        return ring.map(([longitude, latitude]) => [latitude, longitude]);
    });
    return ludhianaBoundaryPromise;
}
function clipWardBoundary(boundary, wardKey) {
    const north = wardKey.startsWith("north"), east = wardKey.endsWith("east");
    let polygon = boundary.slice(0, -1);
    const clip = (points, inside, intersection) => {
        if (!points.length) return [];
        const output = [];
        for (let i = 0; i < points.length; i++) {
            const current = points[i], previous = points[(i + points.length - 1) % points.length];
            const currentInside = inside(current), previousInside = inside(previous);
            if (currentInside) {
                if (!previousInside) output.push(intersection(previous, current));
                output.push(current);
            } else if (previousInside) output.push(intersection(previous, current));
        }
        return output;
    };
    const byLongitude = (longitude, keepGreater) => {
        polygon = clip(polygon, point => keepGreater ? point[1] >= longitude : point[1] <= longitude, (a, b) => {
            const fraction = (longitude - a[1]) / (b[1] - a[1]);
            return [a[0] + fraction * (b[0] - a[0]), longitude];
        });
    };
    const byLatitude = (latitude, keepGreater) => {
        polygon = clip(polygon, point => keepGreater ? point[0] >= latitude : point[0] <= latitude, (a, b) => {
            const fraction = (latitude - a[0]) / (b[0] - a[0]);
            return [latitude, a[1] + fraction * (b[1] - a[1])];
        });
    };
    byLongitude(LUDHIANA_WARD_SPLIT_LONGITUDE, east);
    byLatitude(LUDHIANA_WARD_SPLIT_LATITUDE, north);
    return polygon.length >= 3 ? [...polygon, polygon[0]] : [];
}
function initializeWardMap(boundary) {
    if (!maps.ward) maps.ward = makeLeafletMap("#wardMap", 12);
    const map = maps.ward;
    if (!map) return null;
    $("#wardMap")?.setAttribute("aria-label", tr("Map of four Ludhiana ward regions with public report pins"));
    map.setView(LUDHIANA_CENTER, 12, { animate: false });
    if (!maps.wardAreas) {
        const centerOf = ring => [ring.reduce((total, point) => total + point[0], 0) / ring.length, ring.reduce((total, point) => total + point[1], 0) / ring.length];
        const areas = LUDHIANA_WARDS.map(ward => {
            const polygon = clipWardBoundary(boundary, ward.key);
            if (polygon.length < 4) throw new Error(`The ${ward.name} map area could not be built.`);
            return window.L.polygon([polygon], { color: ward.color, weight: 2.5, fillColor: ward.color, fillOpacity: .23 })
                .bindTooltip(tr(ward.name), { permanent: true, direction: "center", className: "ward-map-label" })
                .openTooltip(centerOf(polygon));
        });
        areas.push(window.L.polyline(boundary, { color: "#f8fafc", weight: 3.5, opacity: .95, lineJoin: "round" }));
        maps.wardAreas = window.L.layerGroup(areas).addTo(map);
        map.fitBounds(window.L.latLngBounds(boundary), { padding: [10, 10] });
    }
    if (!maps.wardReports) maps.wardReports = window.L.layerGroup().addTo(map);
    return map;
}
async function wards() {
    const summary = $("#wards"), message = $("#wardMapMessage");
    if (!summary) return;
    mapDataCache.delete((currentUser?.id || "anonymous") + ":all:all");
    summary.innerHTML = '<div class="card ward-summary-card" role="status">' + esc(tr("Loading current public report data…")) + '</div>';
    if (message) message.textContent = tr("Loading current public report data…");
    try {
        const [payload, boundary] = await Promise.all([publicMapData("all", "all"), loadLudhianaBoundary()]);
        const map = initializeWardMap(boundary);
        const wardKeys = new Set(LUDHIANA_WARDS.map(ward => ward.key));
        const reports = (payload.reports || []).filter(report => wardKeys.has(report.ward));
        const byWard = new Map(LUDHIANA_WARDS.map(ward => [ward.key, { ...ward, reports: [] }]));
        reports.forEach(report => byWard.get(report.ward)?.reports.push(report));
        const activeStatuses = new Set(["assigned", "in_progress", "reopened"]);
        const rankedWards = [...byWard.values()].map(ward => {
            const realReports = ward.reports.filter(report => !report.isDemo);
            const completed = realReports.filter(report => report.status === "closed").length;
            const open = realReports.filter(report => report.status !== "closed").length;
            const departmentOpen = realReports.filter(report => activeStatuses.has(report.status));
            const breached = departmentOpen.filter(report => report.isOverdue || report.isEscalated).length;
            const score = departmentOpen.length ? Math.round((departmentOpen.length - breached) * 100 / departmentOpen.length) : null;
            return { ...ward, completed, open, departmentOpen: departmentOpen.length, breached, score };
        }).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.breached - b.breached || a.name.localeCompare(b.name));
        summary.innerHTML = rankedWards.map((ward, index) => {
            const scoreText = ward.score == null ? tr("No department work pending") : ward.score + "% " + tr("accountability score");
            const color = ward.score == null ? "var(--mut)" : ward.score >= 80 ? "var(--green)" : ward.score >= 50 ? "var(--amber)" : "var(--red)";
            const count = (value, label) => '<span class="ward-count"><b>' + value + '</b> ' + esc(tr(label)) + '</span>';
            return '<article class="card ward-summary-card ' + ward.key.replaceAll("_", "-") + '"><div class="ward-rank-head"><span class="eyebrow">#' + (index + 1) + ' · ' + esc(tr(ward.name)) + '</span><strong style="color:' + color + '">' + esc(scoreText) + '</strong></div><div class="ward-counts">' + count(ward.completed, "completed") + count(ward.open, "open complaints") + count(ward.breached, "SLA breached / escalated") + '</div><small>' + ward.departmentOpen + ' ' + esc(tr("awaiting department work")) + ' · ' + ward.reports.filter(report => !report.isDemo).length + ' ' + esc(tr("mapped reports")) + '</small></article>';
        }).join("");
        if (map && maps.wardReports) {
            maps.wardReports.clearLayers();
            const locations = new Map();
            reports.forEach(report => {
                const key = report.latitude + "," + report.longitude;
                if (!locations.has(key)) locations.set(key, []);
                locations.get(key).push(report);
            });
            for (const reportsAtLocation of locations.values()) reportsAtLocation.forEach((report, index) => {
                let point = [report.latitude, report.longitude];
                if (reportsAtLocation.length > 1) {
                    const center = map.latLngToLayerPoint(point), angle = index * 2 * Math.PI / reportsAtLocation.length;
                    const spread = Math.min(24, 12 + reportsAtLocation.length * 2);
                    point = map.layerPointToLatLng([center.x + Math.cos(angle) * spread, center.y + Math.sin(angle) * spread]);
                }
                const color = markerColor(report);
                const pin = `<svg aria-hidden="true" viewBox="0 0 32 42" width="34" height="42" xmlns="http://www.w3.org/2000/svg"><path fill="${color}" stroke="#fff" stroke-width="1.5" d="M16 1C7.72 1 1 7.72 1 16c0 10.7 15 25 15 25s15-14.3 15-25C31 7.72 24.28 1 16 1Z"/><circle cx="16" cy="16" r="5" fill="#fff"/></svg>`;
                const icon = window.L.divIcon({ className: "", html: `<span style="display:block;width:34px;height:42px;filter:drop-shadow(0 2px 3px #07101999)">${pin}</span>`, iconSize: [38, 42], iconAnchor: [19, 40] });
                window.L.marker(point, { icon, title: `${publicStatusName(report.status)} · ${report.ticketId}` }).bindTooltip(`${esc(report.ticketId)} · ${esc(publicStatusName(report.status))}`).addTo(maps.wardReports);
            });
        }
        if (message) message.textContent = tr("mapped reports in Ludhiana") + ": " + reports.filter(report => !report.isDemo).length + " · " + LUDHIANA_WARDS.map(ward => tr(ward.name) + " " + byWard.get(ward.key).reports.filter(report => !report.isDemo).length).join(" · ");
    } catch (error) {
        summary.innerHTML = '<div class="card ward-summary-card" role="alert">' + esc(error.message || tr("Ward accountability data could not be loaded.")) + '</div>';
        if (message) message.textContent = error.message || tr("Ward accountability data could not be loaded.");
    }
}/* DEPARTMENT OPERATIONS DASHBOARD */
const DUE_SOON_WINDOW_MS = 4 * 60 * 60 * 1000;
const DASHBOARD_ACTIONABLE = new Set(["assigned", "in_progress", "supervisor_review", "reopened"]);
let dashboardQueue = [], dashboardCounts = {}, dashboardOverview = null, dashboardHeadOverview = null, dashboardWardFilter = "all", linkedWorkItems = [];
let dashboardLoaded = false, dashboardPending = null, dashboardFilter = "all", dashboardDrawerTrigger = null;
let dashboardAccountKey = null, dashboardRequestVersion = 0;
let activeDepartmentComplaint = null, activeDepartmentCategories = [], departmentEvidenceStream = null, departmentEvidenceCapture = null;

function resetDashboardForAccountChange() {
    const nextKey = currentUser ? [currentUser.id, currentUser.role, currentUser.department?.id || currentUser.departmentId || ""].join(":") : "anonymous";
    if (nextKey === dashboardAccountKey) return;
    dashboardAccountKey = nextKey;
    dashboardRequestVersion++;
    dashboardPending = null;
    dashboardLoaded = false;
    dashboardQueue = [];
    dashboardCounts = {};
    dashboardOverview = null;
    dashboardHeadOverview = null;
    linkedWorkItems = [];
    dashboardFilter = "all";
    dashboardWardFilter = "all";
    const search = $("#queueSearch"), filter = $("#queueFilter"), wardFilter = $("#wardQueueFilter");
    if (search) search.value = "";
    if (filter) filter.value = "all";
    if (wardFilter) wardFilter.value = "all";
}

function dashStatus(status) {
    const labels = { assigned: "Assigned", in_progress: "In progress", supervisor_review: "Awaiting supervisor review", reopened: "Reopened", resolution_pending_confirmation: "Awaiting citizen", closed: "Closed" };
    return labels[status] || String(status || "Unknown").replace(/[_-]+/g, " ").replace(/\b\w/g, c => c.toUpperCase());
}
function dashDate(value) {
    if (value == null || value === "") return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
}
function dashDateTime(value) {
    const date = dashDate(value);
    return date ? date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Not available";
}
function dashDue(item, at = Date.now()) {
    const date = dashDate(item?.dueAt), actionable = DASHBOARD_ACTIONABLE.has(item?.status);
    if (!date) return { date: null, overdue: false, dueSoon: false, label: "No deadline recorded" };
    const remaining = date.getTime() - at;
    const overdue = actionable && (item.isOverdue === true || remaining < 0);
    const dueSoon = actionable && !overdue && remaining >= 0 && remaining <= DUE_SOON_WINDOW_MS;
    const minutes = Math.max(1, Math.ceil(Math.abs(remaining) / 60000));
    const amount = minutes >= 1440 ? Math.ceil(minutes / 1440) : minutes >= 60 ? Math.ceil(minutes / 60) : minutes;
    const unit = minutes >= 1440 ? (amount === 1 ? "day" : "days") : minutes >= 60 ? (amount === 1 ? "hour" : "hours") : (amount === 1 ? "minute" : "minutes");
    let label;
    if (overdue) label = "Overdue by " + amount + " " + unit;
    else if (item.status === "closed") label = "Closed";
    else if (item.status === "resolution_pending_confirmation") label = "Awaiting citizen";
    else if (item.status === "supervisor_review") label = "Awaiting supervisor review";
    else if (remaining <= 60000) label = "Due now";
    else if (dueSoon) label = "Due in " + amount + " " + unit;
    else {
        const today = new Date(at), start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const dueStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        const days = Math.round((dueStart - start) / 86400000);
        label = days === 1 ? "Due tomorrow" : days > 1 && days < 7 ? "Due in " + days + " days" : "Upcoming";
    }
    return { date, overdue, dueSoon, label };
}
function dashPriority(item) {
    return ({ critical: 0, high: 1, normal: 2, low: 3 })[item?.priority?.level] ?? 2;
}
function dashStatusRank(item) {
    if (DASHBOARD_ACTIONABLE.has(item?.status)) return 0;
    return item?.status === "resolution_pending_confirmation" ? 1 : item?.status === "closed" ? 2 : 3;
}
function compareDashboard(a, b, at) {
    const statusA = dashStatusRank(a), statusB = dashStatusRank(b);
    if (statusA !== statusB) return statusA - statusB;
    const rankA = dashPriority(a), rankB = dashPriority(b);
    if (rankA !== rankB) return rankA - rankB;
    const overdueA = dashDue(a, at).overdue, overdueB = dashDue(b, at).overdue;
    if (overdueA !== overdueB) return overdueA ? -1 : 1;
    const dueA = dashDate(a.dueAt)?.getTime() ?? Infinity, dueB = dashDate(b.dueAt)?.getTime() ?? Infinity;
    if (dueA !== dueB) return dueA - dueB;
    const createdA = dashDate(a.createdAt)?.getTime() ?? Infinity, createdB = dashDate(b.createdAt)?.getTime() ?? Infinity;
    if (statusA === 2 && createdA !== createdB) return createdB - createdA;
    return createdA - createdB || String(a.ticketId || "").localeCompare(String(b.ticketId || ""));
}
function dashMatches(item, filter, at) {
    const due = dashDue(item, at);
    if (filter === "all") return true;
    if (filter === "open") return item.status !== "closed";
    if (filter === "action_required") return due.overdue || item.status === "reopened" || (DASHBOARD_ACTIONABLE.has(item?.status) && item.isEscalated === true);
    if (filter === "overdue") return due.overdue;
    if (filter === "due_soon") return due.dueSoon;
    if (filter === "escalated") return item.isEscalated === true;
    return item.status === filter;
}
function dashMetric(value) {
    if (value == null || value === "") return "--";
    const number = Number(value);
    return Number.isFinite(number) ? new Intl.NumberFormat().format(number) : " ";
}
function renderDashboardKpis() {
    if (!dashboardLoaded) return;
    const admin = currentUser?.role === "administrator";
    let items;
    if (admin) {
        const data = dashboardOverview || {};
        items = [["Total complaints", data.totalComplaints, "All authorized platform records", "all"],
        ["Open", data.openComplaints, "Not yet closed", "open"], ["Overdue", data.overdueComplaints, "Open reports past deadline", "overdue"],
        ["Escalated", data.escalatedComplaints, "Recorded escalation events", "escalated"],
        ["Closed", data.closedComplaints, "Closed records", "closed"]];
    } else {
        const oversight = ["supervisor", "department_head"].includes(currentUser?.role);
        const count = status => Number.isFinite(Number(dashboardCounts[status])) ? Number(dashboardCounts[status]) : dashboardQueue.filter(item => item.status === status).length;
        const active = dashboardQueue.filter(item => DASHBOARD_ACTIONABLE.has(item.status));
        const reopened = new Set(active.filter(item => item.status === "reopened").map(item => String(item.ticketId)));
        const overdue = new Set(active.filter(item => dashDue(item).overdue).map(item => String(item.ticketId)));
        const escalated = new Set(active.filter(item => item.isEscalated === true).map(item => String(item.ticketId)));
        const action = new Set([...reopened, ...overdue, ...escalated]), overdueOnly = [...overdue].filter(id => !reopened.has(id)).length;
        const soon = active.filter(item => dashDue(item).dueSoon).length;
        items = oversight
            ? [["Breached timelines", overdue.size, "Open reports past their department deadline", "overdue"],
            ["Escalated", escalated.size, "Reports with recorded escalation", "escalated"],
            ["Reopened", reopened.size, "Reports reopened for follow-up", "reopened"],
            ["Open reports", active.length, "All unresolved department work", "open"],
            ["Awaiting supervisor review", count("supervisor_review"), "Completed work to review", "supervisor_review"],
            ["Awaiting citizen", count("resolution_pending_confirmation"), "Approved work submitted for citizen review", "resolution_pending_confirmation"]]
            : [["Action required", action.size, "Includes " + overdueOnly + " overdue, " + reopened.size + " reopened, " + escalated.size + " escalated", "action_required"],
            ["Assigned to start", count("assigned"), "Awaiting an officer work update", "assigned"],
            ["In progress", count("in_progress"), "Currently being worked on", "in_progress"],
            ["Due soon", soon, "Deadline within the next 4 hours", "due_soon"],
            ["Awaiting citizen", count("resolution_pending_confirmation"), "Submitted for citizen review", "resolution_pending_confirmation"]];
    }
    $("#kpi").innerHTML = items.map(item => '<button class="card dept-kpi" type="button" data-dashboard-filter="' + esc(item[3]) +
        '" aria-pressed="' + (dashboardFilter === item[3]) + '"><span class="dept-kpi-label">' + esc(item[0]) +
        '</span><strong>' + esc(dashMetric(item[1])) + '</strong><span class="dept-kpi-detail">' + esc(item[2]) + '</span></button>').join("");
}
function renderHeadOverview() {
    const panel = $("#headOverviewPanel"), isHead = currentUser?.role === "department_head";
    panel.hidden = !isHead;
    $("#wardQueueFilterWrap").hidden = !isHead;
    if (!isHead || !dashboardHeadOverview) return;
    const data = dashboardHeadOverview, summary = data.summary || {};
    const wardRows = Array.isArray(data.wards) ? data.wards : [];
    const wardLabels = { north_west: "North-West Ward", north_east: "North-East Ward", south_west: "South-West Ward", south_east: "South-East Ward", unknown: "Unmapped reports" };
    const wards = ["north_west", "north_east", "south_west", "south_east", "unknown"].map(ward => {
        const row = wardRows.find(item => item.ward === ward) || { open: 0, breached: 0, closed: 0 };
        if (ward === "unknown" && !Number(row.open || 0) && !Number(row.closed || 0)) return "";
        const label = wardLabels[ward];
        return '<button type="button" class="head-ward-card" data-head-ward="' + ward + '" aria-label="Filter complaints for ' + label + '"><span class="head-ward-name">' + esc(label) +
            '</span><span class="head-ward-stats"><span><b>' + dashMetric(row.open) + '</b> open</span><span><b>' + dashMetric(row.breached) + '</b> overdue</span><span><b>' + dashMetric(row.closed) + '</b> closed</span></span><span class="head-ward-action">View ward complaints <span aria-hidden="true">→</span></span></button>';
    }).join("");
    const avg = summary.averageResolutionHours == null ? "—" : dashMetric(summary.averageResolutionHours) + " hrs";
    const metrics = [
        ["Open complaints", summary.open], ["Timeline breaches", summary.breached], ["Escalated", summary.escalated],
        ["Awaiting supervisor review", summary.awaitingReview], ["Awaiting citizen", summary.awaitingCitizen],
        ["Closed on time", summary.closedOnTime], ["Closed late", summary.closedLate], ["Average resolution", avg]
    ];
    $("#headWardSummary").innerHTML = '<div class="head-summary-grid">' + metrics.map(([label, value]) =>
        '<article class="head-summary-metric"><span>' + esc(label) + '</span><strong>' + (typeof value === "number" ? dashMetric(value) : esc(value)) + '</strong></article>').join("") +
        '</div><div class="head-ward-heading"><div><h3>Ward performance</h3><p>Choose a ward to filter the complaint queue below.</p></div></div><div class="head-ward-grid">' + wards + '</div>';
    const workload = Array.isArray(data.officerWorkload) ? data.officerWorkload : [];
    $("#headWorkload").innerHTML = workload.length ? '<table><thead><tr><th>Officer</th><th>Assigned open</th><th>Overdue</th></tr></thead><tbody>' +
        workload.map(item => '<tr><td>' + esc(item.officer) + '</td><td>' + dashMetric(item.assigned) + '</td><td>' + dashMetric(item.overdue) + '</td></tr>').join("") +
        '</tbody></table>' : '<p class="dept-muted">No officer workload is available.</p>';
}
async function loadLinkedWork() {
    const host = $("#linkedWorkList"), count = $("#linkedWorkCount");
    if (!host || !currentUser?.role || currentUser.role === "administrator") { if (host) host.innerHTML = ""; return; }
    try {
        const response = await fetch("/api/officer/involvements");
        const payload = await dashboardJson(response, "Could not load linked department work.");
        linkedWorkItems = Array.isArray(payload.involvements) ? payload.involvements : [];
        count.textContent = linkedWorkItems.length + (linkedWorkItems.length === 1 ? " linked work item" : " linked work items");
        if (!linkedWorkItems.length) { host.innerHTML = '<p class="dept-muted">No linked work items have been referred to this department.</p>'; return; }
        let officers = [];
        if (currentUser.role === "supervisor") {
            const officerResponse = await fetch("/api/officer/officers");
            const officerData = await officerResponse.json().catch(() => ({}));
            if (officerResponse.ok) officers = officerData.officers || [];
        }
        const labels = { requested: "Awaiting acceptance", accepted: "Accepted · awaiting assignment", assigned: "Assigned", in_progress: "In progress", supervisor_review: "Awaiting supervisor review", closed: "Completed", declined: "Declined" };
        host.innerHTML = linkedWorkItems.map(item => {
            const supervisorActions = currentUser.role === "supervisor" && item.status === "requested"
                ? '<div class="linked-work-actions"><button class="btn grn" data-involvement-action="accept" data-involvement-id="' + esc(item.id) + '">Accept request</button><button class="btn line" data-involvement-action="decline" data-involvement-id="' + esc(item.id) + '">Decline</button></div>'
                : currentUser.role === "supervisor" && ["accepted", "assigned"].includes(item.status)
                    ? '<div class="linked-work-actions"><select data-involvement-officer="' + esc(item.id) + '"><option value="">Choose officer</option>' + officers.map(officer => '<option value="' + esc(officer.id) + '">' + esc(officer.name) + '</option>').join("") + '</select><button class="btn line" data-involvement-action="assign" data-involvement-id="' + esc(item.id) + '">Assign work</button></div>'
                    : currentUser.role === "supervisor" && item.status === "supervisor_review"
                        ? '<div class="linked-work-actions"><button class="btn grn" data-involvement-action="approve" data-involvement-id="' + esc(item.id) + '">Approve completion</button><button class="btn line" data-involvement-action="return" data-involvement-id="' + esc(item.id) + '">Return to officer</button></div>' : '';
            const officerActions = currentUser.role === "officer" && item.status === "assigned"
                ? '<button class="btn rust" data-involvement-action="start" data-involvement-id="' + esc(item.id) + '">Start linked work</button>'
                : currentUser.role === "officer" && item.status === "in_progress"
                    ? '<div class="linked-work-actions"><button class="btn line" data-involvement-action="progress" data-involvement-id="' + esc(item.id) + '">Log inspection progress</button><button class="btn line" data-involvement-action="delay" data-involvement-id="' + esc(item.id) + '">Record delay</button><button class="btn rust" data-involvement-action="submit" data-involvement-id="' + esc(item.id) + '">Submit for supervisor review</button></div>' : '';
            return '<article class="linked-work-card"><div class="linked-work-top"><div><span class="dept-ticket">' + esc(item.ticketId) + '</span><h3>' + esc(item.department) + ' · ' + esc(item.category) + '</h3><p>' + esc(item.title) + '</p></div><span class="dept-status">' + esc(labels[item.status] || item.status) + '</span></div><p class="linked-work-reason">' + esc(item.reason) + '</p><div class="linked-work-meta"><span>Deadline ' + esc(dashDateTime(item.dueAt)) + '</span>' + (item.officer ? '<span>Officer ' + esc(item.officer) + '</span>' : '') + '</div>' + (item.photos && item.photos.length ? '<div class="linked-work-photos">' + item.photos.map(photo => '<a href="/api/officer/involvements/' + esc(item.id) + '/evidence/' + esc(photo.id) + '" target="_blank" rel="noopener"><img src="/api/officer/involvements/' + esc(item.id) + '/evidence/' + esc(photo.id) + '" alt="Supporting photo" loading="lazy"></a>').join("") + '</div>' : '') + supervisorActions + officerActions + '</article>';
        }).join("");
    } catch (error) { count.textContent = "Linked work unavailable"; host.innerHTML = '<p class="dept-dashboard-feedback is-error">' + esc(error.message) + '</p>'; }
}
function renderAdminAnalytics() {
    const admin = currentUser?.role === "administrator";
    $("#adminAnalytics").hidden = !admin;
    if (!admin || !dashboardOverview) return;
    const data = dashboardOverview;
    const sla = data.resolvedWithinSlaPercent == null ? "Not available" : Number(data.resolvedWithinSlaPercent).toLocaleString(undefined, { maximumFractionDigits: 1 }) + "%";
    const average = data.averageResolutionHours == null ? "Not available" : Number(data.averageResolutionHours).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " hours";
    const metrics = [["Departments represented", data.departments], ["Citizen-confirmed closures", data.citizenConfirmedClosures],
    ["Reopened cases", data.reopenedComplaints], ["Closed within SLA", sla], ["Average resolution time", average]];
    $("#adminAnalyticsGrid").innerHTML = metrics.map(item => '<article class="dept-admin-metric"><span>' + esc(item[0]) +
        '</span><strong>' + esc(typeof item[1] === "number" ? dashMetric(item[1]) : item[1]) + '</strong></article>').join("");
    $("#adminSlaNote").textContent = data.slaNote || "Metrics reflect the authorized administrator overview.";
}
function updateDashboardHeader() {
    const admin = currentUser?.role === "administrator";
    const oversight = ["supervisor", "department_head"].includes(currentUser?.role);
    $("#dashEyebrow").textContent = admin ? "PLATFORM ADMINISTRATION" : oversight ? "DEPARTMENT OVERSIGHT" : "OFFICER WORKSPACE";
    $("#dashTitle").textContent = admin ? "Accountability overview" : oversight ? `${currentUser.role === "supervisor" ? "Supervisor" : "Department head"} dashboard · ${currentUser?.department?.name || "Department"}` : (currentUser?.department?.name || "Department account");
    $("#dashIntro").textContent = admin
        ? "Monitor complaint volume, deadlines, escalation, and resolution outcomes across authorized platform records."
        : oversight ? (currentUser.role === "supervisor" ? "Assign complaints, review officer work, and follow up on overdue cases in your department." : "Review department complaints, breached timelines, and escalations.")
            : "Review this department’s reports, update progress, and submit verified resolutions.";
}
function renderDashboardQueue() {
    if (!dashboardLoaded) return;
    const admin = currentUser?.role === "administrator", at = Date.now();
    const rawSearch = $("#queueSearch").value.trim(), query = rawSearch.toLocaleLowerCase();
    const results = dashboardQueue.filter(item => {
        const loc = item.location || {};
        const text = [item.ticketId, item.title, item.category?.label, item.department?.name,
        dashStatus(item.status), priorityLabel(item.priority?.level), item.priority?.reason,
        loc.latitude, loc.longitude, loc.mapX, loc.mapY]
            .filter(value => value !== null && value !== undefined && value !== "").join(" ").toLocaleLowerCase();
        const lat = Number(item.location?.latitude), lng = Number(item.location?.longitude);
        const ward = item.location?.latitude == null || item.location?.longitude == null ? "unknown" : `${lat >= 30.91204 ? "north" : "south"}_${lng >= 75.85065 ? "east" : "west"}`;
        const inWard = currentUser?.role !== "department_head" || dashboardWardFilter === "all" || ward === dashboardWardFilter;
        return inWard && (!query || text.includes(query)) && dashMatches(item, dashboardFilter, at);
    }).sort((a, b) => compareDashboard(a, b, at));
    $("#queueHead").innerHTML = '<tr><th scope="col">Priority</th><th scope="col">Report photo</th><th scope="col">Ticket and issue</th>' +
        (admin ? '<th scope="col">Department</th>' : '') + '<th scope="col">Location</th><th scope="col">Deadline</th><th scope="col">Status</th><th scope="col">Next action</th></tr>';
    $("#queueCount").textContent = dashboardFilter === "all" && !query
        ? dashboardQueue.length + (dashboardQueue.length === 1 ? " complaint in this authorized queue" : " complaints in this authorized queue")
        : "Showing " + results.length + " of " + dashboardQueue.length + " complaints" + (query ? ' matching "' + rawSearch + '"' : "");
    const cols = admin ? 8 : 7;
    if (!results.length) {
        const message = dashboardQueue.length ? "No complaints match this search and filter." : "No complaints are available in this authorized queue.";
        const clear = dashboardQueue.length && (query || dashboardFilter !== "all" || dashboardWardFilter !== "all")
            ? '<button type="button" class="btn line dept-empty-action" data-dashboard-clear>Clear search and filters</button>' : "";
        $("#queue").innerHTML = '<tr class="dept-empty-row"><td colspan="' + cols + '"><span>' + esc(message) + '</span>' + clear + '</td></tr>';
        renderDashboardKpis();
        return;
    }
    $("#queue").innerHTML = results.map(item => {
        const due = dashDue(item, at), priority = priorityLabel(item.priority?.level);
        const prioritySource = prioritySourceLabel(item.priority?.source);
        const status = String(item.status || "unknown"), loc = item.location || {};
        const hasGps = loc.latitude != null && loc.longitude != null && Number.isFinite(Number(loc.latitude)) && Number.isFinite(Number(loc.longitude));
        const location = hasGps ? Number(loc.latitude).toFixed(4) + ", " + Number(loc.longitude).toFixed(4) :
            loc.mapX != null && loc.mapY != null ? "Schematic map location" : "Not provided";
        const ticket = String(item.ticketId || "Ticket unavailable"), title = String(item.title || "Untitled complaint");
        const category = String(item.category?.label || "Uncategorized");
        const next = status === "supervisor_review" ? "Review officer work" : status === "assigned" ? "Review / start" : status === "reopened" ? "Review / resume" :
            status === "in_progress" ? "Open complaint" : status === "closed" ? "View record" : "View details";
        const urgency = ({ critical: "critical", high: "high", normal: "normal", low: "low" })[item.priority?.level] || "normal";
        const reason = String(item.priority?.reason || "");
        const reportPhotoCell = item.reportPhotoUrl
            ? '<a class="dept-report-photo" href="' + esc(API_BASE + item.reportPhotoUrl) + '" target="_blank" rel="noopener"><img src="' + esc(API_BASE + item.reportPhotoUrl) + '" alt="Open report photo for ' + esc(ticket) + '" loading="lazy" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span hidden>Photo unavailable</span></a>'
            : '<span class="dept-report-photo-missing">Not attached</span>';
        return '<tr class="dept-queue-row"><td data-label="Priority"><span class="dept-priority ' + urgency + '" title="' + esc(reason) + '">' + esc(priority) +
            '</span><span class="dept-priority-source">' + esc(prioritySource) + '</span>' + (item.isEscalated === true ? '<span class="dept-escalated">Escalated</span>' : '') + '</td>' +
            '<td data-label="Report photo" class="dept-report-photo-cell">' + reportPhotoCell + '</td>' +
            '<td data-label="Ticket and issue" class="dept-issue-cell"><span class="dept-ticket">' + esc(ticket) +
            '</span><span class="dept-issue-title">' + esc(title) + '</span><span class="dept-issue-category">' + esc(category) +
            '</span><span class="dept-issue-category">' + Number(item.supportCount || 0) + ' votes · ' + Number(item.commentCount || 0) + ' comments</span></td>' +
            (admin ? '<td data-label="Department">' + esc(item.department?.name || "Department unavailable") + '</td>' : '') +
            '<td data-label="Location">' + esc(location) + '</td><td data-label="Deadline"><span class="dept-deadline ' +
            (due.overdue ? "overdue" : due.dueSoon ? "soon" : "") + '">' + esc(due.label) + '</span><span class="dept-deadline-exact">' +
            esc(due.date ? dashDateTime(due.date) : "No deadline recorded") + '</span></td><td data-label="Status"><span class="dept-status state-' +
            esc(status.replace(/[^a-z0-9_-]/gi, "")) + '">' + esc(dashStatus(status)) +
            '</span></td><td data-label="Next action"><button type="button" class="btn line dept-open-button" data-dashboard-open="' +
            esc(ticket) + '">' + esc(next) + '</button></td></tr>';
    }).join("");
    renderDashboardKpis();
}
function dashboardLoadError(message) {
    const feedback = $("#dashboardFeedback");
    feedback.hidden = false;
    feedback.classList.add("is-error");
    feedback.textContent = dashboardLoaded ? "Refresh failed. Showing the last successful data. " + message : "Dashboard data could not be loaded. " + message;
    if (!dashboardLoaded) {
        $("#kpi").innerHTML = '<p class="dept-muted" role="status">Live metrics are unavailable until the service responds.</p>';
        $("#queue").innerHTML = '<tr class="dept-empty-row"><td colspan="7" role="alert">' + esc(message) + '</td></tr>';
        $("#queueCount").textContent = "Queue unavailable";
    }
}
async function dashboardJson(response, fallback) {
    let payload = {};
    try { payload = await response.json(); } catch { }
    if (!response.ok) throw new Error(tr(payload.error?.message || fallback));
    return payload;
}
function loadOfficerDashboard() {
    if (dashboardPending) return dashboardPending;
    const requestVersion = dashboardRequestVersion;
    updateDashboardHeader();
    const button = $("#queueRefresh"), label = button.textContent, feedback = $("#dashboardFeedback");
    button.disabled = true;
    button.textContent = dashboardLoaded ? "Refreshing..." : "Loading...";
    feedback.hidden = true;
    feedback.classList.remove("is-error");
    if (!dashboardLoaded) {
        $("#kpi").innerHTML = '<p class="dept-muted" role="status">Loading live complaint metrics...</p>';
        $("#queue").innerHTML = '<tr class="dept-empty-row"><td colspan="7" role="status">Loading authorized complaints...</td></tr>';
        $("#queueCount").textContent = "Loading authorized complaints...";
    }
    const request = (async () => {
        try {
            const responses = await Promise.all([fetch("/api/officer/queue"), fetch("/api/officer/counts")]);
            const queueData = await dashboardJson(responses[0], "Could not load the authorized complaint queue.");
            const countData = await dashboardJson(responses[1], "Could not load authorized complaint counts.");
            if (requestVersion !== dashboardRequestVersion) return false;
            if (!Array.isArray(queueData.queue)) throw new Error("The queue response did not contain a valid complaint list.");
            if (!countData.counts || typeof countData.counts !== "object") throw new Error("The counts response was not valid.");
            let overview = null;
            if (currentUser?.role === "administrator") {
                const response = await fetch("/api/admin/overview"), data = await dashboardJson(response, "Could not load platform accountability metrics.");
                if (!data.overview || typeof data.overview !== "object") throw new Error("The administrator metrics response was not valid.");
                overview = data.overview;
            }
            let headOverview = null;
            if (currentUser?.role === "department_head") {
                const response = await fetch("/api/officer/head/overview");
                const data = await dashboardJson(response, "Could not load the department and ward overview.");
                headOverview = data;
            }
            if (requestVersion !== dashboardRequestVersion) return false;
            dashboardQueue = queueData.queue.filter(item => item && typeof item === "object");
            dashboardCounts = countData.counts;
            dashboardOverview = overview;
            dashboardHeadOverview = headOverview;
            dashboardLoaded = true;
            renderAdminAnalytics();
            renderHeadOverview();
            renderDashboardKpis();
            renderDashboardQueue();
            await loadLinkedWork();
            $("#lastRefreshed").textContent = "Last updated " + new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
            feedback.hidden = true;
            feedback.classList.remove("is-error");
            return true;
        } catch (error) {
            if (requestVersion !== dashboardRequestVersion) return false;
            dashboardLoadError(error.message || "The dashboard refresh failed.");
            return false;
        } finally {
            if (requestVersion === dashboardRequestVersion) {
                button.disabled = false;
                button.textContent = label;
            }
        }
    })();
    const trackedPending = request.finally(() => {
        if (requestVersion === dashboardRequestVersion && dashboardPending === trackedPending) dashboardPending = null;
    });
    dashboardPending = trackedPending;
    return trackedPending;
}
function dashEventLabel(event) {
    if (event.note && String(event.note).trim()) return String(event.note);
    if (event.previousStatus && event.newStatus) return "Status changed from " + dashStatus(event.previousStatus) + " to " + dashStatus(event.newStatus) + ".";
    const labels = {
        submitted: "Complaint submitted", status_changed: "Workflow status updated",
        evidence_uploaded: "Resolution evidence uploaded", report_photo_uploaded: "Original report photo attached",
        citizen_confirmed: "Citizen confirmed the resolution", reopened: "Citizen reopened the complaint",
        escalated: "Escalation recorded", note_added: "Timeline note added"
    };
    return labels[event.eventType] || dashStatus(event.eventType || "Workflow event");
}
function dashboardMediaSection(title, files, emptyMessage) {
    const content = files.map(file => {
        const url = evidenceApiUrl(file.id);
        const alt = file.kind === "report" ? "Original report photograph" : "Resolution evidence photograph";
        const locationNote = file.kind === "resolution" && Number.isFinite(file.captureDistanceMeters)
            ? '<small>Captured ' + esc(file.captureDistanceMeters.toFixed(1)) + ' m from reported location (GPS accuracy ±' + esc(Number(file.captureAccuracyMeters || 0).toFixed(0)) + ' m).</small>' : '';
        return '<div class="dept-evidence-item"><img crossorigin="use-credentials" src="' + esc(url) +
            '" alt="' + esc(alt) + '" loading="lazy" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="dept-evidence-error" hidden>Photo could not be loaded.</span><span>' + esc(dashDateTime(file.createdAt)) + '</span>' + locationNote + '</div>';
    }).join("");
    return '<section class="dept-detail-section"><h3>' + esc(title) + '</h3>' +
        (content ? '<div class="dept-evidence-gallery">' + content + '</div>' : '<p class="dept-muted">' + esc(emptyMessage) + '</p>') + '</section>';
}
async function dOpen(ticketId) {
    stopDepartmentEvidenceCamera();
    activeDepartmentComplaint = null;
    if (!$("#drawer").classList.contains("on")) dashboardDrawerTrigger = document.activeElement;
    $("#dBody").innerHTML = '<p class="dept-muted" role="status">Loading complaint details...</p>';
    $("#drawer").classList.add("on");
    try {
        const response = await fetch("/api/officer/complaints/" + encodeURIComponent(ticketId));
        const payload = await dashboardJson(response, "Could not load complaint details."), item = payload.complaint;
        if (!item || typeof item !== "object") throw new Error("Complaint details were not available.");
        activeDepartmentComplaint = item;
        const status = String(item.status || "unknown"), canStart = status === "assigned" || status === "reopened";
        const canComplete = status === "in_progress", evidence = Array.isArray(item.evidence) ? item.evidence : [];
        const currentPriority = PRIORITY_LABELS[item.priority?.level] ? item.priority.level : "normal";
        const priorityReason = String(item.priority?.reason || "");
        const resolution = evidence.filter(file => file.kind === "resolution"), photos = evidence.filter(file => file.kind === "report");
        const due = dashDue(item), loc = item.location || {};
        const hasGps = loc.latitude != null && loc.longitude != null && Number.isFinite(Number(loc.latitude)) && Number.isFinite(Number(loc.longitude));
        let location = '<p class="dept-muted">No reported location is available.</p>';
        if (hasGps) {
            const lat = Number(loc.latitude), lng = Number(loc.longitude);
            const href = "https://www.openstreetmap.org/?mlat=" + encodeURIComponent(lat) + "&mlon=" + encodeURIComponent(lng) + "#map=17/" + encodeURIComponent(lat) + "/" + encodeURIComponent(lng);
            location = '<p>' + esc(lat.toFixed(6) + ", " + lng.toFixed(6)) + '</p><a href="' + href + '" target="_blank" rel="noopener">Open reported location in OpenStreetMap</a>';
        } else if (loc.mapX != null && loc.mapY != null) {
            location = '<p>Schematic map position: ' + esc(Math.round(loc.mapX)) + ", " + esc(Math.round(loc.mapY)) + '</p>';
        }
        const events = Array.isArray(item.events) ? item.events.slice().sort((a, b) =>
            (dashDate(a.createdAt)?.getTime() ?? Infinity) - (dashDate(b.createdAt)?.getTime() ?? Infinity)) : [];
        const isSupervisor = currentUser?.role === "supervisor";
        const isHead = currentUser?.role === "department_head";
        const canInvolveAnotherDepartment = ["officer", "supervisor", "department_head"].includes(currentUser?.role);
        let departmentOfficers = [];
        if (isSupervisor) {
            const officersResponse = await fetch("/api/officer/officers");
            const officersPayload = await dashboardJson(officersResponse, "Could not load department officers.");
            departmentOfficers = Array.isArray(officersPayload.officers) ? officersPayload.officers : [];
        }
        const canUpdateChecklist = ["officer", "administrator"].includes(currentUser?.role) && status !== "closed";
        const supervisorControls = isSupervisor ? '<section class="dept-detail-section"><h3>Supervisor actions</h3>' +
            '<label for="assignOfficer">Assign to officer</label><select id="assignOfficer"><option value="">Choose an officer</option>' +
            departmentOfficers.map(officer => '<option value="' + esc(officer.id) + '"' + (String(item.assignedOfficer?.id || "") === String(officer.id) ? ' selected' : '') + '>' + esc(officer.name) + '</option>').join("") +
            '</select><button type="button" class="btn line" data-supervisor-assign="' + esc(item.ticketId) + '">Save assignment</button><p class="dept-muted" data-supervisor-message role="status"></p>' +
            (status === "supervisor_review" ? '<label for="supervisorReviewReason">Reason (required when returning work)</label><textarea id="supervisorReviewReason" rows="3" maxlength="1000" placeholder="Explain what the officer needs to change"></textarea><div class="row"><button type="button" class="btn grn" data-supervisor-review="approve" data-ticket="' + esc(item.ticketId) + '">Approve for citizen review</button><button type="button" class="btn line" data-supervisor-review="return" data-ticket="' + esc(item.ticketId) + '">Return to officer</button></div><p class="dept-muted" data-review-message role="status"></p>' : '') +
            (item.isEscalated ? '<p class="dept-escalation-note">Already escalated to the department head.</p>' : '<label for="supervisorEscalationReason">Escalation reason</label><textarea id="supervisorEscalationReason" rows="2" maxlength="1000" placeholder="Why does the department head need to review this?"></textarea><button type="button" class="btn line" data-supervisor-escalate="' + esc(item.ticketId) + '">Escalate to department head</button><p class="dept-muted" data-escalation-message role="status"></p>') +
            '</section>' : '';
        let otherDepartmentCategories = [];
        if (canInvolveAnotherDepartment && status !== "closed") {
            const categoryResponse = await fetch("/api/officer/involvement-categories");
            const categoryData = await dashboardJson(categoryResponse, "Could not load other department issue types.");
            otherDepartmentCategories = Array.isArray(categoryData.categories) ? categoryData.categories : [];
        }
        activeDepartmentCategories = otherDepartmentCategories;
        const otherDepartments = [...new Set(otherDepartmentCategories.map(category => category.department_name))];
        const referralControls = canInvolveAnotherDepartment && status !== "closed" ? '<section class="dept-detail-section dept-involvement-section"><h3>Cross-department coordination</h3>' +
            '<button type="button" class="btn dept-involve-trigger" data-involvement-toggle aria-expanded="false">＋ Involve another department</button>' +
            '<div class="dept-involve-form" data-involvement-form hidden>' +
            '<p class="dept-muted">Send a request to the other department. Its supervisor will review and assign the work.</p>' +
            '<label for="secondaryWorkDepartment">Select department</label><select id="secondaryWorkDepartment"><option value="">Choose department</option>' +
            otherDepartments.map(department => '<option value="' + esc(department) + '">' + esc(department) + '</option>').join("") +
            '</select><label for="secondaryWorkCategory">Issue type</label><select id="secondaryWorkCategory" disabled><option value="">Choose department first</option></select>' +
            '<label for="secondaryWorkReason">Reason</label><input id="secondaryWorkReason" maxlength="300" placeholder="e.g. Underground pipeline leakage">' +
            '<label for="secondaryWorkDescription">Description</label><textarea id="secondaryWorkDescription" maxlength="600" rows="3" placeholder="Explain the related issue and any coordination needed"></textarea>' +
            '<label for="secondaryWorkPhotos">Supporting photos <span class="dept-muted">(optional, up to 3)</span></label><input id="secondaryWorkPhotos" type="file" accept="image/jpeg,image/png,image/webp" multiple>' +
            '<button type="button" class="btn dept-involve-send" data-involvement-create="' + esc(item.ticketId) + '">Send department request</button>' +
            '<p class="dept-muted" data-involvement-create-message role="status"></p></div></section>' : '';
        const headControls = isHead && item.isEscalated ? '<section class="dept-detail-section"><h3>Escalated case decision</h3>' +
            '<label for="headDecision">Decision or instruction</label><input id="headDecision" maxlength="120" placeholder="e.g. Prioritize repair this week">' +
            '<label for="headDecisionReason">Reason</label><textarea id="headDecisionReason" rows="3" maxlength="1000" placeholder="Record the reason for your decision"></textarea>' +
            '<button type="button" class="btn rust" data-head-decision="' + esc(item.ticketId) + '">Record department head decision</button><p class="dept-muted" data-head-decision-message role="status"></p></section>' : '';
        const checklistUpdate = canUpdateChecklist ? '<section class="dept-detail-section"><h3>Citizen progress checklist</h3>' +
            '<label for="checklistItem">Update item</label><select id="checklistItem"><option value="acknowledged">Officer acknowledged</option><option value="inspection">Inspection progress</option><option value="delay">Complaint delay reason</option><option value="transfer">Complaint transfer reason</option></select>' +
            '<label for="checklistNote">Update or reason</label><textarea id="checklistNote" rows="3" maxlength="500" placeholder="This update will be visible to the citizen"></textarea>' +
            '<button type="button" class="btn line" data-checklist-submit="' + esc(item.ticketId) + '">Save progress update</button><p class="dept-muted" data-checklist-message role="status"></p></section>' : '';
        const notes = Array.isArray(item.internalNotes) ? item.internalNotes : [];
        const notesSection = canUpdateChecklist ? '<section class="dept-detail-section"><h3>Internal officer notes</h3><p class="dept-muted">These notes are visible only to department staff.</p>' +
            (notes.length ? '<ol class="dept-timeline">' + notes.map(note => '<li><span class="dept-timeline-title">' + esc(note.note) + '</span><time>' + esc(dashDateTime(note.createdAt)) + ' · ' + esc(note.author || 'Staff') + '</time></li>').join('') + '</ol>' : '<p class="dept-muted">No internal notes yet.</p>') +
            '<label for="officerInternalNote">Add internal note</label><textarea id="officerInternalNote" rows="3" maxlength="2000" placeholder="Add a note for department staff"></textarea>' +
            '<button type="button" class="btn line" data-note-submit="' + esc(item.ticketId) + '">Save internal note</button><p class="dept-muted" data-note-message role="status"></p></section>' : '';
        const timeline = events.length ? '<ol class="dept-timeline">' + events.map(event =>
            '<li><span class="dept-timeline-title">' + (priorityEventMarkup(event.note) || esc(dashEventLabel(event))) + '</span><time datetime="' + esc(event.createdAt || "") +
            '">' + esc(dashDateTime(event.createdAt)) + '</time></li>').join("") + '</ol>' :
            '<p class="dept-muted">No workflow events are recorded for this complaint.</p>';
        const escalation = item.isEscalated === true
            ? '<p class="dept-escalation-note">An escalation event is recorded in this complaint history.</p>'
            : '<p class="dept-muted">No escalation is recorded.</p>';
        let action = '<p class="dept-muted">No officer action is available for this workflow state.</p>';
        if (canStart) action = '<button type="button" class="btn rust dept-primary-action" data-dashboard-status="in_progress" data-ticket="' +
            esc(item.ticketId) + '">' + (status === "reopened" ? "Resume work" : "Start work") + '</button>';
        else if (canComplete) action = '<div class="dept-action-stack">' +
            (resolution.length
                ? '<button type="button" class="btn rust dept-primary-action" data-dashboard-status="supervisor_review" data-ticket="' +
                esc(item.ticketId) + '">Submit for supervisor review</button>'
                : '<button type="button" class="btn rust dept-primary-action" disabled aria-describedby="evidenceRequired">Upload evidence before requesting confirmation</button><p class="dept-muted" id="evidenceRequired">At least one successfully uploaded resolution photograph is required.</p>') +
            (hasGps ? '<div class="dept-upload-control"><p class="dept-muted">Capture or choose a resolution photo. The officer GPS fix and its accuracy margin must fit inside 10 km of the reported location at upload.</p>' +
                '<button class="btn line" type="button" data-evidence-start="' + esc(item.ticketId) + '">📍 Check location and open camera</button>' +
                '<button class="btn line" type="button" data-evidence-choose>Use phone camera or choose photo</button>' +
                '<input type="file" accept="image/*" capture="environment" data-evidence-file hidden>' +
                '<video id="evidenceCameraPreview" autoplay playsinline muted hidden></video><img id="evidencePhotoPreview" alt="Captured live resolution evidence" hidden>' +
                '<div class="row"><button class="btn rust" type="button" data-evidence-capture hidden>Take live photo</button>' +
                '<button class="btn line" type="button" data-evidence-retake hidden>Retake live photo</button>' +
                '<button class="btn grn" type="button" data-evidence-upload hidden>Upload captured photo</button></div>' +
                '<p id="evidenceStatus" class="dept-upload-feedback" role="status" aria-live="polite"></p></div>' :
                '<p class="dept-muted">This report has no GPS coordinates, so location-checked resolution evidence cannot be added.</p>') + '</div></div>';
        else if (status === "supervisor_review") action = '<p class="dept-muted">Completed work is awaiting supervisor review.</p>';
        else if (status === "resolution_pending_confirmation") action = '<p class="dept-muted">This resolution is awaiting citizen confirmation.</p>';
        else if (status === "closed") action = '<p class="dept-muted">This complaint is closed following the citizen workflow.</p>';
        const priorityOptions = Object.keys(PRIORITY_LABELS).map(level => '<option value="' + level + '"' + (level === currentPriority ? ' selected' : '') + '>' + esc(priorityLabel(level)) + '</option>').join("");
        const prioritySection = '<section class="dept-detail-section"><h3>' + esc(tr("Priority recommendation")) + '</h3>' +
            '<p><span class="dept-priority ' + currentPriority + '">' + esc(priorityLabel(currentPriority)) + '</span> <span class="dept-priority-source">' +
            esc(prioritySourceLabel(item.priority?.source)) + '</span></p><p class="dept-muted priority-reason">' + esc(priorityReason) + '</p>' +
            '<p class="dept-muted">' + esc(tr("Priority is a recommendation. Department staff can adjust it and record a reason.")) + '</p>' +
            (DASHBOARD_ACTIONABLE.has(status) ? '<div class="priority-edit"><label for="priorityLevel">' + esc(tr("Change priority")) + '</label><select id="priorityLevel" name="priorityLevel">' + priorityOptions +
                '</select><label for="priorityReasonInput">' + esc(tr("Reason for change")) + '</label><textarea id="priorityReasonInput" name="reason" rows="3" maxlength="500" required placeholder="Explain why this priority should change"></textarea>' +
                '<button type="button" class="btn line" ' + (isHead ? 'data-head-priority="' : 'data-dashboard-priority="') + esc(item.ticketId) + '">' + esc(tr("Update priority")) + '</button></div>' : '') + '</section>';
        $("#dBody").innerHTML = '<div class="dept-drawer-header"><div><p class="dept-eyebrow">COMPLAINT RECORD</p><h2>' +
            esc(item.ticketId || "Ticket") + '</h2><p class="dept-drawer-title">' + esc(item.title || "Untitled complaint") +
            '</p></div><button type="button" class="btn line dept-drawer-close" data-dashboard-close aria-label="Close complaint details">Close</button></div>' +
            '<div class="dept-drawer-badges"><span class="dept-status state-' + esc(status.replace(/[^a-z0-9_-]/gi, "")) + '">' +
            esc(dashStatus(status)) + '</span><span class="dept-priority ' + currentPriority +
            '">' + esc(priorityLabel(currentPriority)) + '</span>' + (item.isEscalated === true ? '<span class="dept-escalated">Escalation recorded</span>' : '') +
            '<span class="dept-category">' + esc(item.category?.label || "Uncategorized") + '</span></div>' +
            '<section class="dept-detail-section"><h3>Issue details</h3><p class="dept-description">' + esc(item.description || "No description was provided.") +
            '</p><div class="dept-details-grid"><div><span>Department</span><strong>' + esc(item.department?.name || "Not available") +
            '</strong></div><div><span>Reported</span><strong>' + esc(dashDateTime(item.createdAt)) + '</strong></div>' +
            '<div><span>Deadline</span><strong>' + esc(due.date ? dashDateTime(due.date) : "No deadline recorded") +
            '</strong></div><div><span>Location</span><div>' + location + '</div></div></div></section>' +
            prioritySection + supervisorControls + referralControls + headControls + checklistUpdate + notesSection + dashboardMediaSection("Original report photo", photos, "No original report photograph was attached.") +
            dashboardMediaSection("Resolution evidence", resolution, "No resolution evidence has been uploaded.") +
            '<section class="dept-detail-section"><h3>Deadline and accountability</h3><p class="' +
            (due.overdue ? "dept-deadline overdue" : "dept-deadline") + '">' + esc(due.label) + '</p>' + escalation +
            '</section><section class="dept-detail-section"><h3>Complaint timeline</h3>' + timeline +
            '</section><section class="dept-detail-section dept-next-action"><h3>Next action</h3>' + action + '</section>';
        requestAnimationFrame(() => $("#dBody [data-dashboard-close]")?.focus());
        return true;
    } catch (error) {
        $("#dBody").innerHTML = '<div class="dept-drawer-header"><h2>Complaint details</h2><button type="button" class="btn line" data-dashboard-close>Close</button></div><p role="alert" class="dept-dashboard-feedback is-error">' + esc(error.message) + '</p>';
        return false;
    }
}
function stopDepartmentEvidenceCamera() {
    if (departmentEvidenceStream) departmentEvidenceStream.getTracks().forEach(track => track.stop());
    departmentEvidenceStream = null;
    const video = $("#evidenceCameraPreview");
    if (video) { video.pause(); video.srcObject = null; video.hidden = true; }
    const take = $("#dBody [data-evidence-capture]");
    if (take) take.hidden = true;
}
function evidenceGpsCheck(position, complaint) {
    const location = complaint?.location || {};
    if (location.latitude == null || location.longitude == null) throw new Error("This report has no GPS location to compare with.");
    const latitude = position.coords.latitude, longitude = position.coords.longitude, accuracyMeters = position.coords.accuracy;
    if (![latitude, longitude, accuracyMeters].every(Number.isFinite) || accuracyMeters < 0 || accuracyMeters > RESOLUTION_EVIDENCE_RADIUS_METERS) {
        throw new Error("GPS accuracy must be within the 10 km testing radius. Move outdoors and try again.");
    }
    const distance = distanceMeters({ latitude: Number(location.latitude), longitude: Number(location.longitude) }, { latitude, longitude });
    if (distance + accuracyMeters > RESOLUTION_EVIDENCE_RADIUS_METERS) throw new Error("You are outside the allowed 10 km testing radius. Move closer to the reported location and retry.");
    return { latitude, longitude, accuracyMeters, distanceMeters: distance };
}
function readFreshGpsPosition() {
    if (!navigator.geolocation) return Promise.reject(new Error("This browser does not support GPS location access."));
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve,
        error => reject(new Error(error.code === error.PERMISSION_DENIED ? "Location permission was denied. Allow it in browser settings." : "Could not get a GPS fix. Move outdoors and try again.")),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }));
}
async function startDepartmentEvidenceCamera(ticketId) {
    const status = $("#evidenceStatus"), complaint = activeDepartmentComplaint;
    if (!complaint || complaint.ticketId !== ticketId) return;
    stopDepartmentEvidenceCamera();
    if (departmentEvidenceCapture?.previewUrl) URL.revokeObjectURL(departmentEvidenceCapture.previewUrl);
    departmentEvidenceCapture = null;
    const preview = $("#evidencePhotoPreview"); if (preview) { preview.removeAttribute("src"); preview.hidden = true; }
    const retake = $("#dBody [data-evidence-retake]"), upload = $("#dBody [data-evidence-upload]");
    if (retake) retake.hidden = true; if (upload) upload.hidden = true;
    try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("Live camera capture needs a secure connection and a supported browser.");
        if (status) status.textContent = "Checking your live GPS location…";
        const gps = evidenceGpsCheck(await readFreshGpsPosition(), complaint);
        departmentEvidenceStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        const video = $("#evidenceCameraPreview");
        video.srcObject = departmentEvidenceStream; video.hidden = false; await video.play();
        const take = $("#dBody [data-evidence-capture]"); if (take) take.hidden = false;
        if (status) status.textContent = `Live camera ready. Report pin is ${gps.distanceMeters.toFixed(1)} m away; GPS accuracy ±${gps.accuracyMeters.toFixed(0)} m. We will check location again when you take the photo.`;
    } catch (error) {
        stopDepartmentEvidenceCamera();
        if (status) status.textContent = error.message || "Could not open the camera or verify your location.";
    }
}
async function captureDepartmentEvidence(button) {
    const status = $("#evidenceStatus"), video = $("#evidenceCameraPreview"), complaint = activeDepartmentComplaint;
    if (!video?.videoWidth || !video?.videoHeight || !departmentEvidenceStream || !complaint) {
        if (status) status.textContent = "Open the live camera before taking evidence.";
        return;
    }
    button.disabled = true;
    try {
        if (status) status.textContent = "Checking GPS at capture time…";
        const gps = evidenceGpsCheck(await readFreshGpsPosition(), complaint);
        const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale);
        canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .88));
        if (!blob) throw new Error("The live photo could not be captured. Try again.");
        if (blob.size > 5 * 1024 * 1024) throw new Error("The captured photo exceeds the 5 MB limit. Retake it in a lower resolution.");
        if (departmentEvidenceCapture?.previewUrl) URL.revokeObjectURL(departmentEvidenceCapture.previewUrl);
        const previewUrl = URL.createObjectURL(blob);
        departmentEvidenceCapture = { blob, ...gps, previewUrl };
        stopDepartmentEvidenceCamera();
        const preview = $("#evidencePhotoPreview"); preview.src = previewUrl; preview.hidden = false;
        $("#dBody [data-evidence-retake]").hidden = false;
        $("#dBody [data-evidence-upload]").hidden = false;
        if (status) status.textContent = `Live photo captured ${gps.distanceMeters.toFixed(1)} m from the report pin (GPS accuracy ±${gps.accuracyMeters.toFixed(0)} m). Within the 10 km limit.`;
    } catch (error) {
        if (status) status.textContent = error.message || "The live photo could not be captured.";
    } finally { button.disabled = false; }
}
async function selectDepartmentEvidencePhoto(input) {
    const status = $("#evidenceStatus"), file = input.files?.[0], complaint = activeDepartmentComplaint;
    input.value = "";
    if (!file || !complaint) return;
    try {
        if (status) status.textContent = "Checking your current GPS location…";
        const gps = evidenceGpsCheck(await readFreshGpsPosition(), complaint);
        const blob = await normalizeSelectedPhoto(file);
        if (departmentEvidenceCapture?.previewUrl) URL.revokeObjectURL(departmentEvidenceCapture.previewUrl);
        stopDepartmentEvidenceCamera();
        const previewUrl = URL.createObjectURL(blob);
        departmentEvidenceCapture = { blob, ...gps, previewUrl };
        const preview = $("#evidencePhotoPreview"); preview.src = previewUrl; preview.hidden = false;
        $("#dBody [data-evidence-retake]").hidden = false;
        $("#dBody [data-evidence-upload]").hidden = false;
        if (status) status.textContent = `Photo ready. Current location is ${gps.distanceMeters.toFixed(1)} m from the report pin (GPS accuracy ±${gps.accuracyMeters.toFixed(0)} m), within the 10 km limit.`;
    } catch (error) {
        if (status) status.textContent = error.message || "The photo or location could not be verified.";
    }
}
async function uploadEvidence(ticketId, button) {
    const status = $("#evidenceStatus"), capture = departmentEvidenceCapture;
    if (!capture || !activeDepartmentComplaint || activeDepartmentComplaint.ticketId !== ticketId) {
        if (status) status.textContent = "Take or choose a photo before uploading evidence.";
        return;
    }
    button.disabled = true;
    if (status) status.textContent = "Uploading the location-checked photo securely…";
    try {
        const form = new FormData();
        form.append("file", new File([capture.blob], `resolution-${ticketId}.jpg`, { type: "image/jpeg" }));
        form.append("latitude", String(capture.latitude));
        form.append("longitude", String(capture.longitude));
        form.append("accuracyMeters", String(capture.accuracyMeters));
        const response = await fetch("/api/officer/complaints/" + encodeURIComponent(ticketId) + "/evidence", { method: "POST", body: form });
        const payload = await dashboardJson(response, "Evidence upload failed.");
        if (!payload.evidence?.id) throw new Error("The server did not confirm the evidence upload.");
        if (capture.previewUrl) URL.revokeObjectURL(capture.previewUrl);
        departmentEvidenceCapture = null;
        const refreshed = await dOpen(ticketId);
        toast(refreshed ? "Resolution evidence uploaded from the reported location." : "Evidence uploaded; details could not be refreshed.");
        await loadOfficerDashboard();
    } catch (error) {
        if (status) status.textContent = error.message;
        toast(error.message);
        button.disabled = false;
    }
}
const dClose = () => {
    stopDepartmentEvidenceCamera();
    if (departmentEvidenceCapture?.previewUrl) URL.revokeObjectURL(departmentEvidenceCapture.previewUrl);
    departmentEvidenceCapture = null; activeDepartmentComplaint = null;
    $("#drawer").classList.remove("on");
    const trigger = dashboardDrawerTrigger;
    dashboardDrawerTrigger = null;
    if (trigger?.isConnected) trigger.focus();
};
async function act(ticketId, status) {
    try {
        const response = await fetch("/api/officer/complaints/" + encodeURIComponent(ticketId) + "/status", {
            method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status })
        });
        const payload = await dashboardJson(response, "The complaint could not be updated.");
        if (!payload.complaint) throw new Error("The server did not confirm the workflow update.");
        toast("Complaint status updated");
        await loadOfficerDashboard();
        await dOpen(ticketId);
    } catch (error) { toast(error.message); }
}
async function changePriority(ticketId, button) {
    const select = $("#priorityLevel"), reasonField = $("#priorityReasonInput");
    if (!select || !reasonField || !reasonField.reportValidity()) return;
    const priorityLevel = select.value, reason = reasonField.value.trim();
    if (!reason) { reasonField.focus(); return; }
    button.disabled = true;
    try {
        const response = await fetch("/api/officer/complaints/" + encodeURIComponent(ticketId) + "/priority", {
            method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ priorityLevel, reason })
        });
        const payload = await dashboardJson(response, "Priority could not be updated.");
        if (!payload.complaint) throw new Error(tr("The server did not confirm the priority update."));
        toast(tr("Priority updated"));
        await loadOfficerDashboard();
        await dOpen(ticketId);
    } catch (error) {
        toast(tr(error.message));
        button.disabled = false;
    }
}
async function changeHeadPriority(ticketId, button) {
    const select = $("#priorityLevel"), reasonField = $("#priorityReasonInput");
    if (!select || !reasonField || !reasonField.reportValidity()) return;
    button.disabled = true;
    try {
        const response = await fetch("/api/officer/complaints/" + encodeURIComponent(ticketId) + "/head-priority", {
            method: "PATCH", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ priorityLevel: select.value, reason: reasonField.value.trim() })
        });
        const payload = await dashboardJson(response, "Priority could not be updated.");
        toast("Priority updated"); await loadOfficerDashboard(); await dOpen(ticketId);
    } catch (error) { toast(error.message); button.disabled = false; }
}
$("#queueRefresh").onclick = () => loadOfficerDashboard();
$("#linkedWorkRefresh").onclick = () => loadLinkedWork();
$("#linkedWorkList").addEventListener("click", async event => {
    const button = event.target.closest("[data-involvement-action]");
    if (!button) return;
    const action = button.dataset.involvementAction, id = button.dataset.involvementId;
    let note = "", officerId;
    if (["decline", "return", "submit", "progress", "delay"].includes(action)) {
        const promptText = action === "submit" ? "Summarize the completed work for review:" : action === "progress" ? "Describe the inspection progress:" : action === "delay" ? "Record the delay reason:" : "Enter a reason:";
        note = prompt(promptText)?.trim() || "";
        if (!note) return;
    }
    if (action === "assign") {
        officerId = $("[data-involvement-officer=\"" + id + "\"]")?.value;
        if (!officerId) { toast("Choose an officer first."); return; }
    }
    button.disabled = true;
    try {
        const response = await fetch("/api/officer/involvements/" + encodeURIComponent(id), {
            method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, note, officerId })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error?.message || "Linked work could not be updated.");
        await loadLinkedWork(); await loadOfficerDashboard();
    } catch (error) { toast(error.message); button.disabled = false; }
});
// Keep the department queue fresh while it is open without polling hidden tabs.
window.setInterval(() => {
    if (view === "dash" && document.visibilityState === "visible" && !dashboardPending) void loadOfficerDashboard();
}, 60000);
$("#queueSearch").addEventListener("input", renderDashboardQueue);
$("#queueFilter").addEventListener("change", event => {
    dashboardFilter = event.currentTarget.value;
    renderDashboardKpis();
    renderDashboardQueue();
});
$("#kpi").addEventListener("click", event => {
    const card = event.target.closest("[data-dashboard-filter]");
    if (!card) return;
    dashboardFilter = card.dataset.dashboardFilter;
    $("#queueFilter").value = dashboardFilter;
    renderDashboardKpis();
    renderDashboardQueue();
});
$("#queue").addEventListener("click", event => {
    if (event.target.closest("[data-dashboard-clear]")) {
        $("#queueSearch").value = "";
        dashboardFilter = "all";
        $("#queueFilter").value = "all";
        dashboardWardFilter = "all";
        $("#wardQueueFilter").value = "all";
        renderDashboardKpis();
        renderDashboardQueue();
        $("#queueSearch").focus();
        return;
    }
    const button = event.target.closest("[data-dashboard-open]");
    if (button) dOpen(button.dataset.dashboardOpen);
});
$("#wardQueueFilter").addEventListener("change", event => {
    dashboardWardFilter = event.currentTarget.value;
    renderDashboardQueue();
});
$("#headWardSummary").addEventListener("click", event => {
    const ward = event.target.closest("[data-head-ward]")?.dataset.headWard;
    if (!ward) return;
    dashboardWardFilter = ward;
    $("#wardQueueFilter").value = ward;
    renderDashboardQueue();
    $("#queueTitle").scrollIntoView({ behavior: "smooth", block: "start" });
});
$("#dBody").addEventListener("click", event => {
    if (event.target.closest("[data-dashboard-close]")) return dClose();
    const involvementToggle = event.target.closest("[data-involvement-toggle]");
    if (involvementToggle) {
        const form = $("[data-involvement-form]");
        if (!form) return;
        form.hidden = !form.hidden;
        involvementToggle.setAttribute("aria-expanded", String(!form.hidden));
        return;
    }
    const referralButton = event.target.closest("[data-involvement-create]");
    if (referralButton) {
        const category = $("#secondaryWorkCategory")?.value || "";
        const reason = $("#secondaryWorkReason")?.value.trim() || "";
        const description = $("#secondaryWorkDescription")?.value.trim() || "";
        const supportingPhotos = Array.from($("#secondaryWorkPhotos")?.files || []);
        const message = $("[data-involvement-create-message]");
        if (!category || reason.length < 3 || !description) { if (message) message.textContent = "Select a department and issue type, then enter a reason and description."; return; }
        if (supportingPhotos.length > 3 || supportingPhotos.some(photo => photo.size > 5 * 1024 * 1024)) {
            if (message) message.textContent = "Choose up to 3 photos, each no larger than 5 MB.";
            return;
        }
        referralButton.disabled = true;
        fetch("/api/officer/complaints/" + encodeURIComponent(referralButton.dataset.involvementCreate) + "/involvements", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ category, reason, description })
        }).then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error?.message || "Department referral could not be created.");
            let photoError = "";
            for (const photo of supportingPhotos) {
                const form = new FormData(); form.append("file", photo, photo.name);
                const photoResponse = await fetch("/api/officer/involvements/" + encodeURIComponent(payload.id) + "/evidence", { method: "POST", body: form });
                const photoPayload = await photoResponse.json().catch(() => ({}));
                if (!photoResponse.ok) { photoError = photoPayload.error?.message || "A supporting photo could not be uploaded."; break; }
            }
            toast(photoError ? "Request sent, but a photo could not be attached: " + photoError : "Request sent to " + payload.department);
            await loadLinkedWork(); await loadOfficerDashboard(); await dOpen(referralButton.dataset.involvementCreate);
        }).catch(error => { const current = $("[data-involvement-create-message]"); if (current) current.textContent = error.message; referralButton.disabled = false; });
        return;
    }
    const assignmentButton = event.target.closest("[data-supervisor-assign]");
    const reviewButton = event.target.closest("[data-supervisor-review]");
    const escalationButton = event.target.closest("[data-supervisor-escalate]");
    const headDecisionButton = event.target.closest("[data-head-decision]");
    const headPriorityButton = event.target.closest("[data-head-priority]");
    if (headDecisionButton) {
        const decision = $("#headDecision")?.value.trim() || "", reason = $("#headDecisionReason")?.value.trim() || "";
        if (!decision || !reason) { $("[data-head-decision-message]").textContent = "Enter both the decision and its reason."; return; }
        headDecisionButton.disabled = true;
        fetch("/api/officer/complaints/" + encodeURIComponent(headDecisionButton.dataset.headDecision) + "/head-decision", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, reason })
        }).then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error?.message || "The decision could not be saved.");
            toast("Department head decision recorded"); await loadOfficerDashboard(); await dOpen(headDecisionButton.dataset.headDecision);
        }).catch(error => { const message = $("[data-head-decision-message]"); if (message) message.textContent = error.message; headDecisionButton.disabled = false; });
        return;
    }
    if (headPriorityButton) { changeHeadPriority(headPriorityButton.dataset.headPriority, headPriorityButton); return; }
    const supervisorButton = assignmentButton || reviewButton || escalationButton;
    if (supervisorButton) {
        const ticketId = supervisorButton.dataset.supervisorAssign || supervisorButton.dataset.ticket || supervisorButton.dataset.supervisorEscalate;
        let path, body, messageSelector;
        if (assignmentButton) {
            const officerId = $("#assignOfficer")?.value;
            if (!officerId) { $("[data-supervisor-message]").textContent = "Choose an officer first."; return; }
            path = "/assignment"; body = { officerId }; messageSelector = "[data-supervisor-message]";
        } else if (reviewButton) {
            const reason = $("#supervisorReviewReason")?.value.trim() || "";
            if (reviewButton.dataset.supervisorReview === "return" && !reason) { $("[data-review-message]").textContent = "Enter a reason before returning the work."; return; }
            path = "/review"; body = { decision: reviewButton.dataset.supervisorReview, reason }; messageSelector = "[data-review-message]";
        } else {
            const reason = $("#supervisorEscalationReason")?.value.trim() || "";
            if (!reason) { $("[data-escalation-message]").textContent = "Enter an escalation reason."; return; }
            path = "/escalate"; body = { reason }; messageSelector = "[data-escalation-message]";
        }
        supervisorButton.disabled = true;
        const method = escalationButton ? "POST" : "PATCH";
        fetch("/api/officer/complaints/" + encodeURIComponent(ticketId) + path, {
            method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        }).then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error?.message || "The supervisor action could not be saved.");
            toast(assignmentButton ? "Officer assignment saved" : reviewButton ? "Review decision saved" : "Complaint escalated to the department head");
            await loadOfficerDashboard();
            await dOpen(ticketId);
        }).catch(error => {
            const message = $(messageSelector);
            if (message) message.textContent = error.message;
            supervisorButton.disabled = false;
        });
        return;
    }
    const noteButton = event.target.closest("[data-note-submit]");
    if (noteButton) {
        const field = $("#officerInternalNote"), message = $("[data-note-message]"), note = field?.value.trim();
        if (!note) { if (message) message.textContent = "Enter a note before saving."; return; }
        noteButton.disabled = true;
        fetch("/api/officer/complaints/" + encodeURIComponent(noteButton.dataset.noteSubmit) + "/notes", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note })
        }).then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error?.message || "Could not save the internal note.");
            await dOpen(noteButton.dataset.noteSubmit);
        }).catch(error => { const current = $("[data-note-message]"); if (current) current.textContent = error.message; })
            .finally(() => { if (noteButton.isConnected) noteButton.disabled = false; });
        return;
    }
    const checklistButton = event.target.closest("[data-checklist-submit]");
    if (checklistButton) {
        const note = $("#checklistNote").value.trim(), item = $("#checklistItem").value;
        if (!note) { $("[data-checklist-message]").textContent = "Enter an update before saving."; return; }
        checklistButton.disabled = true;
        fetch("/api/officer/complaints/" + encodeURIComponent(checklistButton.dataset.checklistSubmit) + "/checklist", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item, note })
        }).then(async response => {
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(payload.error?.message || "Could not save the progress update.");
            await dOpen(checklistButton.dataset.checklistSubmit);
            loadOfficerDashboard();
        }).catch(error => {
            const message = $("[data-checklist-message]");
            if (message) message.textContent = error.message;
            checklistButton.disabled = false;
        });
        return;
    }
    const evidenceStart = event.target.closest("[data-evidence-start]");
    if (evidenceStart) return startDepartmentEvidenceCamera(evidenceStart.dataset.evidenceStart);
    if (event.target.closest("[data-evidence-choose]")) return $("#dBody [data-evidence-file]").click();
    const evidenceCapture = event.target.closest("[data-evidence-capture]");
    if (evidenceCapture) return captureDepartmentEvidence(evidenceCapture);
    const evidenceRetake = event.target.closest("[data-evidence-retake]");
    if (evidenceRetake) return startDepartmentEvidenceCamera(activeDepartmentComplaint?.ticketId);
    const evidenceUpload = event.target.closest("[data-evidence-upload]");
    if (evidenceUpload) return uploadEvidence(activeDepartmentComplaint?.ticketId, evidenceUpload);
    const button = event.target.closest("[data-dashboard-status]");
    if (button) { button.disabled = true; act(button.dataset.ticket, button.dataset.dashboardStatus); }
    const priorityButton = event.target.closest("[data-dashboard-priority]");
    if (priorityButton) changePriority(priorityButton.dataset.dashboardPriority, priorityButton);
});
$("#dBody").addEventListener("change", event => {
    if (event.target.id === "secondaryWorkDepartment") {
        const selectedDepartment = event.target.value;
        const categorySelect = $("#secondaryWorkCategory");
        const options = (activeDepartmentCategories || []).filter(category => category.department_name === selectedDepartment);
        categorySelect.innerHTML = '<option value="">Choose issue type</option>' + options.map(category =>
            '<option value="' + esc(category.slug) + '">' + esc(category.label) + '</option>').join("");
        categorySelect.disabled = !options.length;
    }
    const input = event.target.closest("[data-evidence-file]");
    if (input) selectDepartmentEvidencePhoto(input);
});
$("#drawer").addEventListener("click", event => { if (event.target.id === "drawer") dClose(); });
document.addEventListener("keydown", event => { if (event.key === "Escape" && $("#drawer").classList.contains("on")) dClose(); });
$("#landingSearchAction").onclick = () => { const issue = $("#q").value.trim(); if (!issue) { $("#q").focus(); return; } R.cat = guess(issue); $("#desc").value = issue; go("report"); };
const categoryNavBtn = $("#landing-category-action") || $("#landing-explore-action");
if (categoryNavBtn) {
    categoryNavBtn.onclick = () => {
        const shortcutsSec = $("#landing-shortcuts") || $("#cats");
        if (shortcutsSec) {
            shortcutsSec.scrollIntoView({
                behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
                block: "start"
            });
        }
    };
}
$$('.chips span').forEach(c => c.onclick = () => { $("#q").value = c.textContent; R.cat = guess(c.textContent); $("#desc").value = c.textContent; go("report") }); seed(); document.body.classList.toggle("landing-active", view === "home"); nav(); mapUI(); drawMap("#homeMap"); animOn();
async function initializeNearbyLocation() {
    const status = $("#homeMapMessage");
    const showDefaultMapMessage = () => {
        if (status) status.textContent = "Showing public reports for the default map area. Allow location to see nearby issues.";
    };
    const maybeShowLocationPrompt = () => {
        if (!sessionStorage.getItem(locationPromptSessionKey) && !welcomeSetup?.open && !locationSetup?.open) locationSetup?.showModal();
    };
    try {
        const permission = navigator.permissions?.query
            ? await navigator.permissions.query({ name: "geolocation" })
            : null;
        if (permission?.state === "granted") {
            showNearbyReportsAt(await requestDeviceLocation());
            return;
        }
        showDefaultMapMessage();
        maybeShowLocationPrompt();
    } catch {
        showDefaultMapMessage();
        maybeShowLocationPrompt();
    }
}
$("#homeLocationAction")?.addEventListener("click", async event => {
    const button = event.currentTarget;
    const status = $("#homeMapMessage");
    button.disabled = true;
    if (status) status.textContent = "Requesting your location…";
    try {
        showNearbyReportsAt(await requestDeviceLocation());
    } catch (error) {
        if (status) status.textContent = error.message;
    } finally {
        button.disabled = false;
    }
});
void initializeNearbyLocation();
loadSession().then(() => { if (["officer", "supervisor", "department_head", "administrator"].includes(currentUser?.role)) go("dash"); });
const linkedTicket = new URLSearchParams(location.search).get("ticket");
if (/^CIV-[A-F0-9]{16}$/i.test(linkedTicket || "")) {
    $("#tid").value = linkedTicket.toUpperCase();
    setTimeout(() => { go("track"); void trackTicket(linkedTicket); }, 0);
}
addEventListener("scroll", () => { const h = document.documentElement; $("#prog").style.width = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight) * 100 + "%" });
addEventListener("mousemove", e => { const c = e.target.closest && e.target.closest(".card"); if (c) { const r = c.getBoundingClientRect(); c.style.setProperty("--mx", e.clientX - r.left + "px"); c.style.setProperty("--my", e.clientY - r.top + "px") } });
function releaseLandingIntro() { requestAnimationFrame(() => $("#v-home .landing-hero")?.classList.add("landing-ready")); }
const splash = $("#splash"), reduceStartupMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
if (splash) {
    setTimeout(() => {
        splash.classList.add("out");
        setTimeout(() => { splash.remove(); releaseLandingIntro(); }, reduceStartupMotion ? 0 : 360);
    }, reduceStartupMotion ? 0 : 90);
} else releaseLandingIntro();
const mkQR = id => { const q = $("#qr"); q.innerHTML = ""; if (window.QRCode) new QRCode(q, { text: "LOGICLOOPS-TICKET-" + id, width: 120, height: 120 }); else q.textContent = "Ticket " + id; $("#prt").onclick = () => print() };
const N = [{ txt: "● Welcome! Updates on your reports appear here.", t: Date.now() }]; let unread = 1;
const bnUpd = () => { const b = $("#bn"); b.textContent = unread; b.classList.toggle("z", !unread) };
const notify = (txt, id) => { N.unshift({ txt, id, t: now() }); unread++; bnUpd(); const b = $("#bell"); b.classList.remove("ring"); void b.offsetWidth; b.classList.add("ring") };
$("#bellB").onclick = e => { e.stopPropagation(); const p = $("#bellP"); p.innerHTML = N.slice(0, 12).map((n, i) => `<div data-n="${i}">${n.txt}<small>${fmt(now() - n.t)} ago</small></div>`).join(""); p.classList.toggle("on"); unread = 0; bnUpd() };
$("#bellP").onclick = e => { const d = e.target.closest("[data-n]"); if (d && N[d.dataset.n].id) { $("#bellP").classList.remove("on"); const id = N[d.dataset.n].id; if (String(id).startsWith("CIV-")) trackSavedComplaint(id); else openT(id) } };
addEventListener("click", () => $("#bellP").classList.remove("on")); bnUpd();

/* ── PUBLIC METRICS ── */
async function loadPublicMetrics() {
    const totalEl = $("#metricTotal");
    const openEl = $("#metricOpen");
    const overdueEl = $("#metricOverdue");
    const closedEl = $("#metricClosed");
    const statusEl = $("#metricStatus");
    if (!totalEl) return;
    try {
        const response = await fetch("/api/complaints/metrics", { cache: "no-store" });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload) throw new Error("Platform metrics could not be loaded.");
        const values = [payload.total, payload.open, payload.overdue, payload.closed].map(Number);
        if (!values.every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("Platform metrics response was invalid.");
        const [total, open, overdue, closed] = values;
        totalEl.textContent = String(total);
        openEl.textContent = String(open);
        overdueEl.textContent = String(overdue);
        closedEl.textContent = String(closed);

        if (statusEl) {
            statusEl.textContent = total > 0
                ? (window.civicI18n?.translate("{{count}} public mapped reports recorded in database.") || "{{count}} public mapped reports recorded in database.").replace("{{count}}", String(total))
                : (window.civicI18n?.translate("No public reports recorded yet in database.") || "No public reports recorded yet in database.");
        }
    } catch {
        if (statusEl) statusEl.textContent = window.civicI18n?.translate("Platform metrics currently unavailable.") || "Platform metrics currently unavailable.";
    }
}

function initLandingExperience() {
    const landing = $("#v-home"), hero = landing?.querySelector(".landing-hero"); if (!landing || !hero) return;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduceMotion) hero.classList.add("landing-intro");
    if (!reduceMotion && "IntersectionObserver" in window) {
        const observer = new IntersectionObserver(entries => entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            entry.target.classList.add("is-visible"); observer.unobserve(entry.target);
        }), { threshold: .14, rootMargin: "0px 0px -4% 0px" });
        const targets = landing.querySelectorAll(".landing-problem .landing-eyebrow, .landing-problem h2, .landing-problem .problem-copy, .landing-metrics .metrics-head > *, .metric-card, .landing-workflow .landing-eyebrow, .landing-workflow h2, .workflow-step, .landing-proof .proof-layout > *, .landing-shortcuts .landing-eyebrow, .landing-shortcuts h2, .landing-search, .landing-shortcuts .chips, .landing-shortcuts h3, #cats > *, .landing-final .landing-section-inner > *");
        targets.forEach((element, index) => { element.classList.add("landing-reveal"); element.style.setProperty("--reveal-delay", Math.min(index % 5, 4) * 90 + "ms"); observer.observe(element); });
        const workflow = landing.querySelector(".workflow-line");
        if (workflow) { const workflowObserver = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { workflow.classList.add("workflow-active"); workflowObserver.disconnect(); } }, { threshold: .25 }); workflowObserver.observe(workflow); }

    }

    const frame = $("#heroMapFrame"), depth = $("#heroMapDepth");
    if (!reduceMotion && matchMedia("(pointer: fine)").matches && frame) {
        let raf = 0;
        frame.addEventListener("pointermove", event => {
            const bounds = frame.getBoundingClientRect();
            const nx = (event.clientX - bounds.left) / bounds.width - .5;
            const ny = (event.clientY - bounds.top) / bounds.height - .5;
            const tiltX = ny * -12;
            const tiltY = nx * 14;

            if (!raf) raf = requestAnimationFrame(() => {
                frame.style.setProperty("--map-tilt-x", tiltX.toFixed(2) + "deg");
                frame.style.setProperty("--map-tilt-y", tiltY.toFixed(2) + "deg");
                frame.style.setProperty("--map-scale", "1.02");
                frame.style.setProperty("--mouse-x", ((nx + 0.5) * 100).toFixed(1) + "%");
                frame.style.setProperty("--mouse-y", ((ny + 0.5) * 100).toFixed(1) + "%");
                if (depth) {
                    depth.style.setProperty("--pointer-offset-x", (nx * 20).toFixed(1) + "px");
                    depth.style.setProperty("--pointer-offset-y", (ny * 15).toFixed(1) + "px");
                }
                raf = 0;
            });
        });
        frame.addEventListener("pointerleave", () => {
            cancelAnimationFrame(raf); raf = 0;
            frame.style.setProperty("--map-tilt-x", "0deg");
            frame.style.setProperty("--map-tilt-y", "0deg");
            frame.style.setProperty("--map-scale", "1");
            if (depth) {
                depth.style.setProperty("--pointer-offset-x", "0px");
                depth.style.setProperty("--pointer-offset-y", "0px");
            }
        });
    }

    if (!reduceMotion && frame) {
        let scrollRaf = 0;
        const updateScrollMotion = () => {
            scrollRaf = 0; const bounds = hero.getBoundingClientRect();
            const progress = Math.max(0, Math.min(1, -bounds.top / Math.max(1, bounds.height)));
            frame.style.setProperty("--scroll-shift", (progress * 54).toFixed(1) + "px");
            frame.style.setProperty("--scroll-scale", (1 - progress * .075).toFixed(3));
            frame.style.setProperty("--scroll-tilt", (progress * 2.5).toFixed(2) + "deg");
        };
        addEventListener("scroll", () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(updateScrollMotion); }, { passive: true });
        updateScrollMotion();
    }
}
initLandingExperience();
loadPublicMetrics();
reveal(); window.civicI18n?.setLanguage(LG); setInterval(tick, 5000);

/* ============================================================
   CivicTrack · Animation Enhancement Pack (JS)
   All code appended after existing script.js
   ============================================================ */

(function () {
    'use strict';
    const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

    /* â”€â”€ Utility â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function onReady(fn) {
        if (document.readyState !== 'loading') fn();
        else document.addEventListener('DOMContentLoaded', fn);
    }

    /* â”€â”€ 1. Particle / Star Field Canvas â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initParticleCanvas() {
        if (reduceMotion()) return;
        const hero = document.querySelector('.landing-hero');
        if (!hero) return;

        const canvas = document.createElement('canvas');
        canvas.id = 'particleCanvas';
        hero.insertBefore(canvas, hero.firstChild);

        const ctx = canvas.getContext('2d');
        let W, H, particles, raf;

        const ORANGE = '#f0a36c';
        const BLUE = '#06B6D4';
        const WHITE = '#c8d6e0';
        const PARTICLE_COUNT = 140;

        function resize() {
            W = canvas.width = hero.offsetWidth;
            H = canvas.height = hero.offsetHeight;
        }

        function randomParticle() {
            const isPulse = Math.random() < 0.12;
            const isOrange = Math.random() < 0.18;
            const isBlue = !isOrange && Math.random() < 0.10;
            return {
                x: Math.random() * (W || 800),
                y: Math.random() * (H || 600),
                r: isPulse ? (1.5 + Math.random() * 2.2) : (0.4 + Math.random() * 1.2),
                vx: (Math.random() - 0.5) * 0.22,
                vy: (Math.random() - 0.5) * 0.18,
                color: isPulse ? ORANGE : isOrange ? ORANGE : isBlue ? BLUE : WHITE,
                alpha: 0.25 + Math.random() * 0.65,
                twinkleSpeed: 0.008 + Math.random() * 0.018,
                twinklePhase: Math.random() * Math.PI * 2,
                isPulse,
                pulsePhase: Math.random() * Math.PI * 2,
                pulseSpeed: 0.018 + Math.random() * 0.022,
                baseR: 0,
            };
        }

        function initParticles() {
            resize();
            particles = [];
            for (let i = 0; i < PARTICLE_COUNT; i++) {
                const p = randomParticle();
                p.baseR = p.r;
                particles.push(p);
            }
        }

        let t = 0;
        function draw() {
            if (!document.getElementById('particleCanvas')) return;
            raf = requestAnimationFrame(draw);
            ctx.clearRect(0, 0, W, H);
            t += 1;

            particles.forEach(p => {
                p.x += p.vx;
                p.y += p.vy;
                if (p.x < -4) p.x = W + 4;
                if (p.x > W + 4) p.x = -4;
                if (p.y < -4) p.y = H + 4;
                if (p.y > H + 4) p.y = -4;

                // twinkle
                const twinkle = Math.sin(t * p.twinkleSpeed + p.twinklePhase);
                const alpha = Math.max(0.05, p.alpha + twinkle * 0.28);

                // pulse radius for orange pulser
                if (p.isPulse) {
                    p.r = p.baseR + Math.sin(t * p.pulseSpeed + p.pulsePhase) * p.baseR * 0.8;
                    // outer glow ring
                    const grd = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 4.5);
                    grd.addColorStop(0, `rgba(240,163,108,${(alpha * 0.45).toFixed(3)})`);
                    grd.addColorStop(1, 'rgba(240,163,108,0)');
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, p.r * 4.5, 0, Math.PI * 2);
                    ctx.fillStyle = grd;
                    ctx.fill();
                }

                ctx.beginPath();
                ctx.arc(p.x, p.y, Math.max(0.3, p.r), 0, Math.PI * 2);
                ctx.fillStyle = p.color;
                ctx.globalAlpha = alpha;
                ctx.fill();
                ctx.globalAlpha = 1;
            });
        }

        initParticles();
        draw();

        const resizeObserver = new ResizeObserver(() => {
            resize();
            // redistribute particles proportionally
            if (particles && W && H) {
                particles.forEach(p => {
                    p.x = Math.random() * W;
                    p.y = Math.random() * H;
                });
            }
        });
        resizeObserver.observe(hero);

        // Pause when tab hidden
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) cancelAnimationFrame(raf);
            else draw();
        });
    }

    /* â”€â”€ 2. Animated Counter Numbers (.stat b) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initStatCounters() {
        if (reduceMotion()) return;
        function easeOut(t) { return 1 - Math.pow(1 - t, 3); }

        function animateCounter(el) {
            const raw = el.textContent.trim();
            const isPercent = raw.endsWith('%');
            const target = parseFloat(raw.replace(/[^0-9.]/g, ''));
            if (isNaN(target) || target === 0) return;
            const duration = Math.min(1800, 600 + target * 4);
            const start = performance.now();
            function frame(now) {
                const progress = Math.min(1, (now - start) / duration);
                const value = Math.round(easeOut(progress) * target);
                el.textContent = value + (isPercent ? '%' : '');
                if (progress < 1) requestAnimationFrame(frame);
                else el.textContent = raw;
            }
            requestAnimationFrame(frame);
        }

        const statObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    animateCounter(entry.target);
                    statObserver.unobserve(entry.target);
                }
            });
        }, { threshold: 0.5 });

        function observeStats() {
            document.querySelectorAll('.stat b').forEach(el => {
                if (!el.dataset.counterWatched) {
                    el.dataset.counterWatched = '1';
                    statObserver.observe(el);
                }
            });
        }

        // Re-observe when dashboard is populated
        const dashObs = new MutationObserver(observeStats);
        const kpi = document.getElementById('kpi');
        if (kpi) dashObs.observe(kpi, { childList: true });
        observeStats();
    }

    /* â”€â”€ 3. Magnetic Hover Effect on Buttons â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initMagneticButtons() {
        if (reduceMotion()) return;
        if (!matchMedia('(pointer: fine)').matches) return;

        function attachMagnetic(el) {
            if (el.dataset.magneticAttached) return;
            el.dataset.magneticAttached = '1';
            let raf = 0;

            el.addEventListener('mousemove', e => {
                if (raf) return;
                raf = requestAnimationFrame(() => {
                    const r = el.getBoundingClientRect();
                    const cx = r.left + r.width / 2;
                    const cy = r.top + r.height / 2;
                    const dx = (e.clientX - cx) / (r.width / 2);
                    const dy = (e.clientY - cy) / (r.height / 2);
                    el.style.transform = `translate(${dx * 7}px, ${dy * 5}px) translateY(-2px)`;
                    raf = 0;
                });
            });
            el.addEventListener('mouseleave', () => {
                cancelAnimationFrame(raf);
                raf = 0;
                el.style.transform = '';
            });
        }

        function attachAll() {
            document.querySelectorAll('.btn.rust, .landing-primary').forEach(attachMagnetic);
        }

        attachAll();
        // Re-attach when nav or views update
        const bodyObs = new MutationObserver(attachAll);
        bodyObs.observe(document.body, { childList: true, subtree: true });
    }

    /* â”€â”€ 4. Glitch Text on #landing-title â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initGlitch() {
        if (reduceMotion()) return;
        const title = document.getElementById('landing-title');
        if (!title) return;
        title.setAttribute('data-text', title.textContent);

        function triggerGlitch() {
            if (document.hidden) return;
            title.classList.remove('glitch-active');
            void title.offsetWidth; // reflow
            title.classList.add('glitch-active');
            setTimeout(() => title.classList.remove('glitch-active'), 260);
        }

        // Trigger every 4â€“8 seconds
        function scheduleGlitch() {
            const delay = 4000 + Math.random() * 4000;
            setTimeout(() => {
                triggerGlitch();
                scheduleGlitch();
            }, delay);
        }
        scheduleGlitch();
    }

    /* â”€â”€ 5. Morphing Blobs injected into landing hero â”€â”€â”€â”€â”€â”€ */
    function initBlobs() {
        if (reduceMotion()) return;
        const hero = document.querySelector('.landing-hero');
        if (!hero || hero.querySelector('.landing-blob')) return;
        ['landing-blob landing-blob-1',
            'landing-blob landing-blob-2',
            'landing-blob landing-blob-3'].forEach(cls => {
                const div = document.createElement('div');
                div.className = cls;
                hero.appendChild(div);
            });
    }

    /* â”€â”€ 6. Scroll-Triggered Parallax on Landing Sections â”€â”€ */
    function initParallax() {
        if (reduceMotion()) return;
        let rafP = 0;

        const problemH2 = document.querySelector('.landing-problem h2');
        const proofMark = document.querySelector('.landing-proof .proof-mark');

        function updateParallax() {
            rafP = 0;
            if (problemH2) {
                const r = problemH2.getBoundingClientRect();
                const progress = (window.innerHeight - r.top) / (window.innerHeight + r.height);
                const shift = Math.min(40, Math.max(-40, (progress - 0.5) * -45));
                problemH2.style.transform = `translateY(${shift.toFixed(1)}px)`;
            }
            if (proofMark) {
                const r = proofMark.getBoundingClientRect();
                const progress = (window.innerHeight - r.top) / (window.innerHeight + r.height);
                const shift = Math.min(28, Math.max(-28, (progress - 0.5) * -32));
                proofMark.style.transform = `translateY(${shift.toFixed(1)}px)`;
            }
        }

        window.addEventListener('scroll', () => {
            if (!rafP) rafP = requestAnimationFrame(updateParallax);
        }, { passive: true });

        updateParallax();
    }

    /* â”€â”€ 7. Character Reveal on Section Headings â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initCharReveal() {
        if (reduceMotion()) return;

        const headings = [
            '.landing-problem h2',
            '.landing-workflow h2',
            '.landing-shortcuts h2',
            '.landing-final h2',
        ];

        function splitChars(el) {
            if (el.dataset.charSplit) return;
            el.dataset.charSplit = '1';
            const raw = (el.getAttribute('data-raw-title') || el.textContent).trim();
            el.setAttribute('data-raw-title', raw);
            el.textContent = '';
            el.classList.add('char-reveal');

            // Split into words by whitespace so individual words never break mid-word
            const words = raw.split(/\s+/);
            let charIndex = 0;

            words.forEach((wordText, wIdx) => {
                const wordWrap = document.createElement('span');
                wordWrap.className = 'char-word';

                for (const ch of wordText) {
                    const span = document.createElement('span');
                    span.className = 'char';
                    span.textContent = ch;
                    span.dataset.ci = String(charIndex++);
                    wordWrap.appendChild(span);
                }

                el.appendChild(wordWrap);

                // Insert standard breakable whitespace between words
                if (wIdx < words.length - 1) {
                    el.appendChild(document.createTextNode(' '));
                }
            });
        }

        function revealChars(el) {
            splitChars(el);
            el.querySelectorAll('.char').forEach((span) => {
                const idx = parseInt(span.dataset.ci || '0', 10);
                span.style.animationDelay = (idx * 28) + 'ms';
                span.style.animationPlayState = 'running';
            });
        }

        const charObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    revealChars(entry.target);
                    charObserver.unobserve(entry.target);
                }
            });
        }, { threshold: 0.25 });

        headings.forEach(sel => {
            const el = document.querySelector(sel);
            if (el) {
                splitChars(el);
                el.querySelectorAll('.char').forEach(s => {
                    s.style.animationPlayState = 'paused';
                });
                charObserver.observe(el);
            }
        });
    }

    /* â”€â”€ 8. Ripple Effect on .btn clicks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initRipple() {
        function addRipple(e) {
            const btn = e.currentTarget;
            const r = btn.getBoundingClientRect();
            const size = Math.max(r.width, r.height) * 1.4;
            const x = e.clientX - r.left - size / 2;
            const y = e.clientY - r.top - size / 2;
            const ripple = document.createElement('span');
            ripple.className = 'ripple-wave';
            ripple.style.cssText = `width:${size}px;height:${size}px;left:${x}px;top:${y}px;`;
            btn.appendChild(ripple);
            ripple.addEventListener('animationend', () => ripple.remove());
        }

        function attachRipple(btn) {
            if (!btn.dataset.rippleAttached) {
                btn.dataset.rippleAttached = '1';
                btn.addEventListener('click', addRipple);
            }
        }

        function attachAll() {
            document.querySelectorAll('.btn').forEach(attachRipple);
        }
        attachAll();
        const bodyObs = new MutationObserver(attachAll);
        bodyObs.observe(document.body, { childList: true, subtree: true });
    }

    /* â”€â”€ 9. Enhanced Page Transition Wipe â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initPageWipe() {
        if (reduceMotion()) return;

        // Create overlay
        const overlay = document.createElement('div');
        overlay.id = 'page-wipe-overlay';
        document.body.appendChild(overlay);

        // Intercept the go() function
        const originalGo = window.go;
        if (typeof originalGo !== 'function') return;

        window.go = function (v) {
            if (reduceMotion()) return originalGo(v);

            overlay.classList.remove('wipe-in', 'wipe-out');
            void overlay.offsetWidth;
            overlay.classList.add('wipe-in');

            const duration = 200;
            setTimeout(() => {
                originalGo(v);
                overlay.classList.remove('wipe-in');
                overlay.classList.add('wipe-out');
                overlay.addEventListener('animationend', () => {
                    overlay.classList.remove('wipe-out');
                }, { once: true });
            }, duration);
        };
    }

    /* â”€â”€ 11. Animated Progress Bar showProg â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initProg() {
        const prog = document.getElementById('prog');
        if (!prog) return;

        window.showProg = function () {
            if (reduceMotion()) return;
            prog.style.transition = 'none';
            prog.style.width = '0%';
            prog.style.opacity = '1';
            void prog.offsetWidth;
            prog.classList.add('prog-animating');
            prog.style.width = '100%';
            setTimeout(() => {
                prog.style.opacity = '0';
                setTimeout(() => {
                    prog.style.transition = 'none';
                    prog.style.width = '0%';
                    prog.style.opacity = '1';
                    prog.classList.remove('prog-animating');
                }, 400);
            }, 640);
        };

        // Hook into go() to call showProg
        const goAfterWipe = window.go;
        const goRef = typeof window._origGoForProg === 'function' ? window._origGoForProg : window.go;
        // We hook the scroll-based progress separately; showProg is separate UX
        // Wire it: when any nav button / go() is called, fire showProg
        document.getElementById('nav')?.addEventListener('click', () => {
            if (!reduceMotion()) window.showProg?.();
        });
    }

    /* â”€â”€ 12. Card 3D Tilt Effect â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initCardTilt() {
        if (reduceMotion()) return;
        if (!matchMedia('(pointer: fine)').matches) return;

        const TILT = 10; // max degrees

        function attachTilt(el) {
            if (el.dataset.tiltAttached) return;
            el.dataset.tiltAttached = '1';
            let raf = 0;

            el.addEventListener('mousemove', e => {
                if (raf) return;
                raf = requestAnimationFrame(() => {
                    const r = el.getBoundingClientRect();
                    const nx = (e.clientX - r.left) / r.width - 0.5;
                    const ny = (e.clientY - r.top) / r.height - 0.5;
                    const rx = ny * TILT;
                    const ry = -nx * TILT;
                    el.style.transform = `perspective(700px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-3px) scale(1.015)`;
                    el.style.boxShadow = `0 18px 40px rgba(79,70,229,${(0.08 + Math.abs(nx) * 0.12).toFixed(3)})`;
                    raf = 0;
                });
            });
            el.addEventListener('mouseleave', () => {
                cancelAnimationFrame(raf); raf = 0;
                el.style.transform = '';
                el.style.boxShadow = '';
            });
        }

        function attachAll() {
            document.querySelectorAll('.feat .card, .card.cat, .strip > div').forEach(attachTilt);
        }

        attachAll();
        const obs = new MutationObserver(attachAll);
        obs.observe(document.body, { childList: true, subtree: true });
    }

    /* â”€â”€ 13. Tick SVG Glow Pulse + Particle Burst â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    function initTickEffect() {
        const svgObs = new MutationObserver(() => {
            const tick = document.querySelector('#s4 .tick');
            if (!tick || tick.dataset.glowDone) return;
            const s4 = document.getElementById('s4');
            if (!s4 || s4.hidden) return;
            tick.dataset.glowDone = '1';

            if (reduceMotion()) return;

            tick.classList.add('tick-glow-pulse');

            // Particle burst
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position:relative;display:inline-block;';
            tick.parentNode.insertBefore(wrap, tick);
            wrap.appendChild(tick);

            const burst = document.createElement('div');
            burst.className = 'tick-burst';
            burst.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
            wrap.appendChild(burst);

            const COLORS = ['#10B981', '#34D399', '#f0a36c', '#06B6D4', '#a7f3d0'];
            for (let i = 0; i < 18; i++) {
                const angle = (i / 18) * Math.PI * 2;
                const dist = 55 + Math.random() * 45;
                const bx = Math.cos(angle) * dist;
                const by = Math.sin(angle) * dist;
                const sp = document.createElement('span');
                sp.style.cssText = `
                    left:50%; top:50%;
                    width:${5 + Math.random() * 6}px;
                    height:${5 + Math.random() * 6}px;
                    background:${COLORS[i % COLORS.length]};
                    animation-delay:${(Math.random() * 120).toFixed(0)}ms;
                `;
                sp.style.setProperty('--bx', bx + 'px');
                sp.style.setProperty('--by', by + 'px');
                burst.appendChild(sp);
            }
            setTimeout(() => burst.remove(), 900);
        });

        const s4 = document.getElementById('s4');
        if (s4) svgObs.observe(s4, { attributes: true, attributeFilter: ['hidden'] });
    }

    /* â”€â”€ 15. Staggered List Animations for queue/mine/wards â”€ */
    function initStaggeredLists() {
        function applyStagger(container) {
            if (!container) return;
            const children = [...container.children];
            children.forEach((child, i) => {
                child.classList.remove('stagger-in');
                void child.offsetWidth;
                child.classList.add('stagger-in');
                child.style.animationDelay = (i * 55) + 'ms';
            });
        }

        ['queue', 'mine', 'wards'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            const obs = new MutationObserver(() => {
                if (reduceMotion()) return;
                applyStagger(el);
            });
            obs.observe(el, { childList: true });
        });
    }

    /* Civic Track: Continuous background image rotation
   Only controls the seven .problem-bg-image elements.
   Existing website functionality remains unchanged. */

    function initCivicProblemBackgroundRotation() {
        const section = document.querySelector(
            '#landing-problem, .landing-problem'
        );

        if (!section || section.dataset.problemRotationStarted === 'true') {
            return;
        }

        const images = [...section.querySelectorAll('.problem-bg-image')];

        if (images.length < 2) {
            console.warn(
                `Civic Track: Expected at least two .problem-bg-image elements; found ${images.length}.`
            );
            return;
        }

        section.dataset.problemRotationStarted = 'true';

        // Request all local background files immediately. Do not wait for load events:
        // a deferred image can otherwise prevent the rotation timer from ever starting.
        images.forEach(image => {
            image.loading = 'eager';
            image.decoding = 'async';
        });

        let activeIndex = images.findIndex(image =>
            image.classList.contains('is-active')
        );

        if (activeIndex < 0) activeIndex = 0;

        images.forEach((image, index) => {
            image.classList.toggle('is-active', index === activeIndex);
        });

        window.setInterval(() => {
            images[activeIndex].classList.remove('is-active');
            activeIndex = (activeIndex + 1) % images.length;
            images[activeIndex].classList.add('is-active');
        }, 3500);
    }
    /* â”€â”€ Boot all enhancements â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
    onReady(function () {
        initCivicProblemBackgroundRotation();
        initBlobs();
        initParticleCanvas();
        initGlitch();
        initCharReveal();
        initParallax();
        initRipple();
        initPageWipe();
        initProg();
        initMagneticButtons();
        initCardTilt();
        initStatCounters();
        initTickEffect();
        initStaggeredLists();
    });

})();


// /* Civic Track: Continuous background image rotation
//    Only controls the seven .problem-bg-image elements.
//    Existing website functionality remains unchanged. */

// (function initCivicProblemBackgroundRotation() {
//     'use strict';

//     function startProblemImageRotation() {
//         const section = document.querySelector('#landing-problem');

//         // Prevent duplicate initialization.
//         if (
//             !section ||
//             section.dataset.problemRotationStarted === 'true'
//         ) {
//             return;
//         }

//         const images = Array.from(
//             section.querySelectorAll('.problem-bg-image')
//         );

//         // At least two images are required for rotation.
//         if (images.length < 2) {
//             console.warn(
//                 'Civic Track: Background images were not found. ' +
//                 'Check the .problem-bg-image class in your HTML.'
//             );
//             return;
//         }

//         section.dataset.problemRotationStarted = 'true';

//         // Preload images to help prevent delays during transitions.
//         images.forEach(image => {
//             image.loading = 'eager';

//             if (image.complete && image.naturalWidth > 0) {
//                 return;
//             }

//             const preload = new Image();
//             preload.src = image.currentSrc || image.src;
//         });

//         // Find the currently active image.
//         let activeIndex = images.findIndex(image =>
//             image.classList.contains('is-active')
//         );

//         if (activeIndex < 0) {
//             activeIndex = 0;
//         }

//         // Ensure exactly one image is initially active.
//         images.forEach((image, index) => {
//             image.classList.toggle(
//                 'is-active',
//                 index === activeIndex
//             );
//         });

//         // Rotate every two seconds, continuously.
//         // After the last image, return to the first.
//         window.setInterval(() => {
//             const nextIndex =
//                 (activeIndex + 1) % images.length;

//             // Activate the next image.
//             images[nextIndex].classList.add('is-active');

//             // Deactivate the previous image.
//             images[activeIndex].classList.remove('is-active');

//             activeIndex = nextIndex;
//         }, 2000);
//     }

//     // Start when the document is ready.
//     if (document.readyState === 'loading') {
//         document.addEventListener(
//             'DOMContentLoaded',
//             startProblemImageRotation,
//             { once: true }
//         );
//     } else {
//         startProblemImageRotation();
//     }
// })();


