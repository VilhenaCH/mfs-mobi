import { initializeApp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
import { createNativeCompanion } from "./mfs-native.js?v=1.1.0";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  setPersistence,
  browserSessionPersistence,
  browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  collection,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  onSnapshot,
  writeBatch,
  serverTimestamp,
  deleteField
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app-check.js";

const CONFIG = window.MFS_FIREBASE_CONFIG || {};
const FIREBASE = CONFIG.firebase || {};

const SHIFT_LABELS = { manha: "Manhã", tarde: "Tarde", noite: "Noite", integral: "Integral" };
const SHIFT_CODES = { M: "manha", T: "tarde", N: "noite", I: "integral" };
const SHIFT_ORDER = ["manha", "tarde", "noite", "integral"];
const STATUS_INFO = {
  G: { key: "enviada", label: "Com frequência", cls: "sent", short: "OK" },
  R: { key: "pendente", label: "Frequência pendente", cls: "pending", short: "!" },
  B: { key: "justificada", label: "Falta de frequência justificada pelo técnico", cls: "justified technician-status", short: "J" },
  J: { key: "justificada", label: "Frequência justificada pela escola", cls: "justified", short: "J" },
  X: { key: "nao_letivo", label: "Não letivo", cls: "no-school", short: "–" },
  ".": { key: "sem_registro", label: "Sem registro", cls: "blank", short: "" },
  "?": { key: "desconhecido", label: "Desconhecido", cls: "blank", short: "?" }
};
const STATUS_CHAR = { enviada: ["G"], pendente: ["R"], justificada: ["J","B"], nao_letivo: ["X"], sem_registro: ["."] };
const Native = createNativeCompanion(globalThis.chrome,window);
const MONTH_NAMES = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];

const state = {
  user: null,
  profile: null,
  schools: {},
  schoolCatalog: {},
  months: {},
  records: {},
  historicalRecords: {},
  nativeSnapshot: null,
  schoolSyncSaving: false,
  nativeProjection: null,
  nativeFingerprint: null,
  nativeScan: null,
  nativePollTimer: null,
  month: localISODate().slice(0, 7),
  search: "",
  shift: "TODOS",
  status: "TODOS",
  preview: null,
  dailyPreview: null,
  chargeGroups: [],
  chargeView: sessionStorage.getItem("mfs-charge-view") || "cards",
  opsDate: localISODate(),
  opsShift: "TODOS",
  opsChargeView: sessionStorage.getItem("mfs-ops-charge-view") || "cards",
  opsChargeGroups: [],
  syncRuns: [],
  editor: null,
  bulkSelection: new Map(),
  dragSelection: null,
  suppressStatusClickUntil: 0,
  schoolProfileId: null,
  schoolProfileData: null,
  schoolHistoryId: null,
  schoolHistoryRecords: {},
  schoolHistoryMonth: null,
  schoolHistoryDay: null,
  schoolHistoryPanel: "calendar",
  schoolHistoryRequest: 0,
  schoolCredentials: [],
  vaultPassphrase: null,
  assistantSettings: { waterIntervalMinutes: 90, lastWaterAt: null },
  tasks: {},
  assistantEvents: {},
  assistantOps: null,
  unsubTasks: null,
  unsubAssistantSettings: null,
  unsubAssistantEvents: null,
  clockTimer: null,
  assistantRefreshTimer: null,
  alertTimer: null,
  dayWatchTimer: null,
  autoPendingBusy: false,
  lastAutoPendingDate: null,
  lastAutoPendingSchoolCount: 0,
  autoPendingDebounce: null,
  unsubSchools: null,
  unsubMonths: null,
  unsubMonthRecords: null
};

let app = null;
let auth = null;
let db = null;
let toastTimer = null;
let calendarObserver = null;
let monitorRenderTimer = null;
let monitorSearchTimer = null;
const VIRTUAL_CALENDAR_MARGIN = "600px 0px 800px 0px";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function configured() {
  const required = ["apiKey","authDomain","projectId","appId"];
  return required.every(key => FIREBASE[key] && !String(FIREBASE[key]).includes("COLE_AQUI"));
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", "'":"&#39;", '"':"&quot;"
  }[c]));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function showOnlyGate(gateId) {
  ["configGate","loginGate","pendingGate"].forEach(id => { const el = $("#" + id); if (el) el.hidden = id !== gateId; });
  if ($("#appShell")) $("#appShell").hidden = true;
}

function showApp() {
  ["configGate","loginGate","pendingGate"].forEach(id => { const el = $("#" + id); if (el) el.hidden = true; });
  $("#appShell").hidden = false;
}

function showToast(message) {
  const toast = $("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}


let activeSelectPortal = null;
let selectPortalFrame = 0;

function restoreSelectMenu(wrapper) {
  if (!wrapper) return;
  const menu = wrapper._mfsMenu;
  const trigger = wrapper._mfsTrigger;
  if (!menu) return;

  menu.classList.remove("portal-open", "portal-above");
  menu.removeAttribute("style");
  if (menu.parentNode !== wrapper) wrapper.appendChild(menu);
  trigger?.setAttribute("aria-expanded", "false");
  wrapper.classList.remove("open");

  if (activeSelectPortal === wrapper) activeSelectPortal = null;
}

function closeCustomSelects(except = null) {
  $$(".mfs-select.open").forEach(wrapper => {
    if (wrapper !== except) restoreSelectMenu(wrapper);
  });
}

function positionSelectPortal(wrapper) {
  if (!wrapper || !wrapper.classList.contains("open")) return;

  const trigger = wrapper._mfsTrigger;
  const menu = wrapper._mfsMenu;
  if (!trigger || !menu) return;

  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (rect.bottom < -8 || rect.top > vh + 8) {
    restoreSelectMenu(wrapper);
    return;
  }

  if (vw <= 720) {
    menu.style.position = "fixed";
    menu.style.left = "12px";
    menu.style.right = "12px";
    menu.style.top = "auto";
    menu.style.bottom = "12px";
    menu.style.width = "auto";
    menu.style.maxHeight = "min(52vh, 360px)";
    menu.classList.remove("portal-above");
    return;
  }

  const margin = 10;
  const gap = 6;
  const width = Math.min(Math.max(rect.width, 150), vw - margin * 2);
  let left = rect.left;
  if (left + width > vw - margin) left = vw - margin - width;
  left = Math.max(margin, left);

  const spaceBelow = vh - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  const openAbove = spaceBelow < 180 && spaceAbove > spaceBelow;
  const available = Math.max(110, openAbove ? spaceAbove : spaceBelow);

  menu.style.position = "fixed";
  menu.style.left = `${Math.round(left)}px`;
  menu.style.right = "auto";
  menu.style.width = `${Math.round(width)}px`;
  menu.style.maxHeight = `${Math.min(300, Math.floor(available))}px`;

  if (openAbove) {
    menu.style.top = "auto";
    menu.style.bottom = `${Math.round(vh - rect.top + gap)}px`;
    menu.classList.add("portal-above");
  } else {
    menu.style.top = `${Math.round(rect.bottom + gap)}px`;
    menu.style.bottom = "auto";
    menu.classList.remove("portal-above");
  }
}

function scheduleSelectPortalPosition() {
  if (!activeSelectPortal) return;
  cancelAnimationFrame(selectPortalFrame);
  selectPortalFrame = requestAnimationFrame(() => positionSelectPortal(activeSelectPortal));
}

function openSelectPortal(wrapper) {
  if (!wrapper || wrapper.classList.contains("disabled")) return;
  closeCustomSelects(wrapper);

  const menu = wrapper._mfsMenu;
  const trigger = wrapper._mfsTrigger;
  if (!menu || !trigger) return;

  wrapper.classList.add("open");
  trigger.setAttribute("aria-expanded", "true");
  document.body.appendChild(menu);
  menu.classList.add("portal-open");
  activeSelectPortal = wrapper;
  positionSelectPortal(wrapper);
}

function enhanceSelect(select) {
  if (!select || select.multiple || select.hasAttribute("data-native-control")) return;

  // Selects já inicializados não devem ser reconstruídos automaticamente.
  // A atualização explícita é feita por syncCustomSelect() quando necessário.
  if (select.dataset.mfsSelect === "1") return;

  select.dataset.mfsSelect = "1";
  const wrapper = document.createElement("div");
  wrapper.className = "mfs-select";
  select.parentNode.insertBefore(wrapper, select);
  wrapper.appendChild(select);
  select.classList.add("mfs-native-select");

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "mfs-select-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.innerHTML = '<span class="mfs-select-value"></span><span class="mfs-select-chevron">⌄</span>';

  const menu = document.createElement("div");
  menu.className = "mfs-select-menu mfs-select-portal";
  menu.setAttribute("role", "listbox");

  wrapper.append(trigger, menu);
  wrapper._mfsMenu = menu;
  wrapper._mfsTrigger = trigger;

  let lastMenuSignature = "";

  const refresh = () => {
    const selected = select.options[select.selectedIndex] || select.options[0];
    trigger.querySelector(".mfs-select-value").textContent = selected?.textContent?.trim() || "Selecionar";
    trigger.disabled = select.disabled;
    wrapper.classList.toggle("disabled", select.disabled);

    // Só reconstrói as opções quando alguma opção realmente mudou.
    // Isso evita churn de DOM e mantém o elemento clicado estável entre pointerdown/click.
    const signature = [...select.options].map(option => [
      option.value,
      option.textContent.trim(),
      option.selected ? "1" : "0",
      option.disabled ? "1" : "0"
    ].join("\u0001")).join("\u0002");

    if (signature === lastMenuSignature) return;
    lastMenuSignature = signature;

    menu.innerHTML = [...select.options].map(option => `
      <button type="button" class="mfs-select-option ${option.selected ? "selected" : ""}" role="option"
        data-value="${escapeHtml(option.value)}" aria-selected="${option.selected ? "true" : "false"}" ${option.disabled ? "disabled" : ""}>
        <span>${escapeHtml(option.textContent.trim())}</span>${option.selected ? '<i>✓</i>' : ''}
      </button>`).join("");
  };

  select._mfsRefresh = refresh;
  refresh();

  trigger.addEventListener("click", event => {
    event.stopPropagation();
    if (select.disabled) return;
    if (wrapper.classList.contains("open")) restoreSelectMenu(wrapper);
    else openSelectPortal(wrapper);
  });

  menu.addEventListener("click", event => {
    event.stopPropagation();
    const optionButton = event.target.closest(".mfs-select-option");
    if (!optionButton || optionButton.disabled) return;
    const nextValue = optionButton.dataset.value;
    if (select.value !== nextValue) {
      select.value = nextValue;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      syncCustomSelect(select);
    }
    if (wrapper.isConnected) restoreSelectMenu(wrapper);
  });

  select.addEventListener("change", refresh);
}

function enhanceAllSelects(root = document) {
  $$("select", root).forEach(enhanceSelect);
}

function syncCustomSelect(select) {
  select?._mfsRefresh?.();
}

function initCustomSelectSystem() {
  // Inicializa apenas os selects já existentes. Selects criados dinamicamente
  // são inicializados explicitamente pelo componente que os criou.
  // NÃO observar o body inteiro: isso causava um loop de MutationObserver ->
  // refresh -> innerHTML -> MutationObserver, travando a interface e invalidando cliques.
  enhanceAllSelects();

  document.addEventListener("click", event => {
    if (event.target.closest(".mfs-select-menu")) return;
    closeCustomSelects();
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeCustomSelects();
  });

  window.addEventListener("resize", scheduleSelectPortalPosition, { passive: true });
  window.addEventListener("scroll", scheduleSelectPortalPosition, { passive: true, capture: true });
}

function initMotionInteractions() {
  document.addEventListener("pointerdown", event => {
    const target = event.target.closest(".button,.mini-button,.quick-action,.view-switch-button,.assistant-top-button,.google-login-button");
    if (!target || target.disabled) return;
    const rect = target.getBoundingClientRect();
    const ripple = document.createElement("span");
    ripple.className = "mfs-ripple";
    ripple.style.left = `${event.clientX - rect.left}px`;
    ripple.style.top = `${event.clientY - rect.top}px`;
    target.appendChild(ripple);
    ripple.addEventListener("animationend", () => ripple.remove(), { once: true });
  });
}

function statusBadgeHtml(char, compact = false) {
  const info = STATUS_INFO[char] || STATUS_INFO["?"];
  return `<span class="transition-status ${info.cls} ${compact ? "compact" : ""}">${escapeHtml(info.label)}</span>`;
}

function changeBadgeHtml(before, after) {
  const same = before === after;
  return `<span class="transition-change ${same ? "same" : "changed"}">${same ? "Sem mudança" : "Atualiza"}</span>`;
}

function localISODate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDateBR(value) {
  const [y,m,d] = String(value || "").split("-");
  return y && m && d ? `${d}/${m}/${y}` : value;
}

function monthLabel(month) {
  const [year, mo] = month.split("-").map(Number);
  return `${MONTH_NAMES[mo - 1] || mo} de ${year}`;
}

function daysInMonth(month) {
  const [year, mo] = month.split("-").map(Number);
  return new Date(year, mo, 0).getDate();
}

function recordShifts(record) {
  return SHIFT_ORDER.filter(shift => record?.s?.[shift]);
}

function normalizeShiftList(list) {
  const values = Array.isArray(list) ? list : [];
  return SHIFT_ORDER.filter(shift => values.includes(shift));
}

function effectiveShiftsForSchool(schoolId, record = null) {
  const meta = state.schools[schoolId] || {};
  if (record?.month && isNativeMonth(record.month)) return recordShifts(record);
  // Quando o Companion já calibrou a escola, inclusive uma lista vazia é intencional.
  if (meta.expectedShiftSource === "companion" && Array.isArray(meta.expectedShifts)) {
    return normalizeShiftList(meta.expectedShifts);
  }
  // Compatibilidade temporária com bases anteriores até a primeira sincronização Companion.
  if (Array.isArray(meta.expectedShifts) && meta.expectedShifts.length) return normalizeShiftList(meta.expectedShifts);
  if (Array.isArray(meta.shifts) && meta.shifts.length) return normalizeShiftList(meta.shifts);
  return recordShifts(record || state.records[schoolId]);
}

function expectedShiftSeed(schoolId, record = null) {
  return effectiveShiftsForSchool(schoolId, record);
}

function expectedShiftLabelList(schoolId, record = null) {
  return effectiveShiftsForSchool(schoolId, record).map(shift => SHIFT_LABELS[shift] || shift);
}

function statusChar(record, shift, day) {
  const str = record?.s?.[shift] || "";
  return str[day - 1] || ".";
}

function setStatusChar(record, shift, day, char, month) {
  const ndays = daysInMonth(month);
  record.s ||= {};
  let str = String(record.s[shift] || "");
  if (str.length < ndays) str = str.padEnd(ndays, ".");
  if (str.length > ndays) str = str.slice(0, ndays);
  const arr = [...str];
  arr[day - 1] = char;
  record.s[shift] = arr.join("");
  return record;
}

function isAdmin() {
  return state.profile?.active === true && state.profile?.role === "admin";
}

async function startFirebase() {
  $("#currentHostname").textContent = window.location.hostname || "arquivo local";
  if (!configured()) {
    showOnlyGate("configGate");
    return;
  }

  app = initializeApp(FIREBASE);
  auth = getAuth(app);
  db = getFirestore(app);

  if (CONFIG.appCheckSiteKey) {
    try {
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(CONFIG.appCheckSiteKey),
        isTokenAutoRefreshEnabled: true
      });
    } catch (error) {
      console.warn("App Check não pôde ser inicializado:", error);
    }
  }

  await setPersistence(auth, CONFIG.sessionOnly === false ? browserLocalPersistence : browserSessionPersistence);

  onAuthStateChanged(auth, handleAuthState);
}

async function handleAuthState(user) {
  cleanupSubscriptions();
  closeSyncModal();
  closeNativeReport();
  state.user = user || null;
  state.profile = null;
  state.schools = {};
  state.schoolCatalog = {};
  state.months = {};
  state.records = {};
  state.historicalRecords = {};
  state.nativeSnapshot = null;
  state.nativeProjection = null;
  state.nativeFingerprint = null;
  state.nativeScan = null;
  state.syncRuns = [];
  resetSchoolHistory();
  $("#schoolDirectorySearch").value = "";

  if (!user) {
    showOnlyGate("loginGate");
    return;
  }

  try {
    const profileSnap = await getDoc(doc(db, "users", user.uid));
    const profile = profileSnap.exists() ? profileSnap.data() : null;

    if (!profile || profile.active !== true) {
      await requestAccess(user);
      $("#pendingUserName").textContent = user.displayName || "Usuário Google";
      $("#pendingUserEmail").textContent = user.email || "";
      $("#pendingUserUid").textContent = user.uid;
      showOnlyGate("pendingGate");
      return;
    }

    state.profile = { uid: user.uid, ...profile };
    enterAuthorizedApp();
  } catch (error) {
    console.error(error);
    showToast("Não foi possível validar seu acesso. Confira as regras do Firestore.");
    showOnlyGate("pendingGate");
    $("#pendingUserName").textContent = user.displayName || "Usuário";
    $("#pendingUserEmail").textContent = user.email || "";
    $("#pendingUserUid").textContent = user.uid;
  }
}

async function requestAccess(user) {
  const ref = doc(db, "accessRequests", user.uid);
  await setDoc(ref, {
    uid: user.uid,
    email: user.email || "",
    displayName: user.displayName || "",
    photoURL: user.photoURL || "",
    requestedAt: serverTimestamp()
  }, { merge: true });
}

function cleanupSubscriptions() {
  for (const key of ["unsubSchools","unsubMonths","unsubMonthRecords","unsubTasks","unsubAssistantSettings","unsubAssistantEvents"]) {
    if (typeof state[key] === "function") state[key]();
    state[key] = null;
  }
  for (const timerKey of ["clockTimer","assistantRefreshTimer","alertTimer","dayWatchTimer"]) {
    if (state[timerKey]) clearInterval(state[timerKey]);
    state[timerKey] = null;
  }
  if (state.autoPendingDebounce) clearTimeout(state.autoPendingDebounce);
  state.autoPendingDebounce = null;
  clearTimeout(state.nativePollTimer);
  state.nativePollTimer = null;
  state.vaultPassphrase = null;
}

function enterAuthorizedApp() {
  showApp();
  setMonitorPerformanceMode(true);
  const user = state.user;
  $("#userName").textContent = state.profile.displayName || user.displayName || user.email || "Usuário";
  $("#userRole").textContent = state.profile.role === "admin" ? "Administrador" : "Técnico";
  const avatar = $("#userAvatar");
  if (user.photoURL) {
    avatar.src = user.photoURL;
    avatar.hidden = false;
  } else {
    avatar.removeAttribute("src");
    avatar.hidden = true;
  }
  $$(".admin-only").forEach(el => { el.hidden = !isAdmin(); });
  if ($("#opsDate") && !$("#opsDate").value) $("#opsDate").value = localISODate();
  subscribeSchools();
  subscribeMonths();
  subscribeMonthRecords(state.month);
  if (Native.id()) refreshNativeConnection().catch(() => {});
  if (isAdmin()) loadUserManagement();
  enhanceAllSelects();
  startAssistantEngine();

}

function subscribeSchools() {
  state.unsubSchools = onSnapshot(collection(db, "schools"), snapshot => {
    const schools = {};
    snapshot.forEach(snap => { schools[snap.id] = { id: snap.id, ...snap.data() }; });
    state.schoolCatalog = schools;
    refreshNativeProjection();
    renderSchoolDirectory();
    scheduleMonitorRender();

  }, error => {
    console.error(error);
    showToast("Falha ao carregar as escolas do Firestore.");
  });
}

function subscribeMonths() {
  state.unsubMonths = onSnapshot(collection(db, "months"), snapshot => {
    const months = {};
    snapshot.forEach(snap => { months[snap.id] = { id: snap.id, ...snap.data() }; });
    state.months = months;
    renderMonthSelect();
    renderSchoolDirectory();
    scheduleMonitorRender();
    if (state.schoolHistoryId && $("#view-school")?.classList.contains("active")) loadSchoolHistory();
  }, error => console.error("Falha ao carregar meses:", error));
}

function subscribeMonthRecords(month) {
  if (typeof state.unsubMonthRecords === "function") state.unsubMonthRecords();
  state.unsubMonthRecords = null;
  state.historicalRecords = {};
  setVisibleMonthRecords();
  renderMonitor();
  if (isNativeMonth(month)) return;
  state.unsubMonthRecords = onSnapshot(collection(db, "months", month, "schools"), snapshot => {
    if (state.month !== month) return;
    const records = {};
    snapshot.forEach(snap => records[snap.id] = snap.data());
    state.historicalRecords = records;
    setVisibleMonthRecords();
    scheduleMonitorRender();

  }, error => {
    console.error(error);
    showToast(`Não foi possível carregar ${monthLabel(month)}.`);
  });
}

async function getMonthRecordsOnce(month) {
  if (isNativeMonth(month)) return clone(state.nativeProjection.recordsByMonth[month] || {});
  if (month === state.month) return clone(state.records);
  const snapshot = await getDocs(collection(db, "months", month, "schools"));
  const records = {};
  snapshot.forEach(snap => records[snap.id] = snap.data());
  return visibleHistoricalRecords(records);
}

function availableMonths() {
  const months = new Set([...Object.keys(state.months),...Object.keys(state.nativeProjection?.months || {})]);
  months.add(state.month);
  return [...months].filter(Boolean).sort();
}

function renderMonthSelect() {
  const select = $("#monthSelect");
  if (!select) return;
  const months = availableMonths();
  select.innerHTML = months.slice().reverse().map(m => `<option value="${m}" ${m === state.month ? "selected" : ""}>${monthLabel(m)}</option>`).join("");
  enhanceSelect(select);
  syncCustomSelect(select);
}

function countStatuses(records, shiftFilter = "TODOS") {
  const counts = { G:0, R:0, J:0, B:0, X:0, ".":0 };
  Object.entries(records || {}).forEach(([schoolId, record]) => {
    const expected = effectiveShiftsForSchool(schoolId, record);
    const shifts = shiftFilter === "TODOS" ? expected : [shiftFilter].filter(s => expected.includes(s));
    shifts.forEach(shift => {
      const value = record?.s?.[shift] || "";
      for (const ch of value) counts[ch] = (counts[ch] || 0) + 1;
    });
  });
  return counts;
}

function latestDataDay(records, month) {
  const max = daysInMonth(month);
  for (let day = max; day >= 1; day--) {
    for (const [schoolId, record] of Object.entries(records || {})) {
      for (const shift of effectiveShiftsForSchool(schoolId, record)) {
        const ch = statusChar(record, shift, day);
        if (["G","R","J","B"].includes(ch)) return day;
      }
    }
  }
  return null;
}

function renderSummary() {
  const counts = countStatuses(state.records, state.shift);
  const schoolCount = Object.keys(state.records).length;
  const latest = latestDataDay(state.records, state.month);
  $("#summaryGrid").innerHTML = `
    <article class="card summary-card school-card-kpi clickable" data-summary-filter="TODOS"><span class="label">Escolas</span><strong class="value">${schoolCount}</strong><div class="note">presentes neste mês</div></article>
    <article class="card summary-card sent-card clickable" data-summary-filter="enviada"><span class="label">Com frequência</span><strong class="value">${counts.G || 0}</strong><div class="note">clique para filtrar</div></article>
    <article class="card summary-card pending-card clickable" data-summary-filter="pendente"><span class="label">Pendentes</span><strong class="value">${counts.R || 0}</strong><div class="note">clique para filtrar</div></article>
    <article class="card summary-card justified-card clickable" data-summary-filter="justificada"><span class="label">Justificadas</span><strong class="value">${counts.J + counts.B}</strong><div class="note">${latest ? `situação até o dia ${String(latest).padStart(2,"0")}` : "sem situação registrada"}</div></article>`;
  $$('[data-summary-filter]').forEach(card => card.addEventListener('click', () => {
    state.status = card.dataset.summaryFilter;
    $("#statusFilter").value = state.status;
    renderMonitor();
  }));
}

function schoolMatches(schoolId, meta, record) {
  const query = normalizeText(state.search);
  if (query) {
    const hay = normalizeText([meta?.name, meta?.area, meta?.city, meta?.inep].join(" "));
    if (!hay.includes(query)) return false;
  }
  const expected = effectiveShiftsForSchool(schoolId, record);
  if (state.shift !== "TODOS" && !expected.includes(state.shift)) return false;
  if (state.status !== "TODOS") {
    const target = STATUS_CHAR[state.status];
    const shifts = state.shift === "TODOS" ? expected : [state.shift].filter(shift => expected.includes(shift));
    if (!shifts.some(shift => (target || []).some(status => (record?.s?.[shift] || "").includes(status)))) return false;
  }
  return true;
}

function scheduleMonitorRender(delay = 90) {
  clearTimeout(monitorRenderTimer);
  monitorRenderTimer = setTimeout(() => {
    requestAnimationFrame(() => {
      renderMonitor();
      if ($("#view-school")?.classList.contains("active") && !state.schoolHistoryId) renderSchoolDirectory();
    });
  }, delay);
}

function virtualCalendarPlaceholder() {
  return `<div class="calendar-virtual-placeholder" aria-hidden="true">
    <div class="virtual-placeholder-bar"></div>
    <div class="virtual-placeholder-grid"></div>
    <span>Calendário otimizado</span>
  </div>`;
}

function restoreBulkSelectionInCalendar(calendar) {
  if (!calendar || !state.bulkSelection?.size) return;
  calendar.querySelectorAll("[data-selection-key]").forEach(button => {
    if (state.bulkSelection.has(button.dataset.selectionKey)) {
      button.classList.add("bulk-selected");
    }
  });
}

function hydrateSchoolCalendar(card) {
  if (!card?.isConnected || card.dataset.calendarHydrated === "1") return;
  const schoolId = card.dataset.schoolId;
  const calendar = card.querySelector(".virtual-calendar");
  const record = state.records[schoolId];
  if (!calendar || !record) return;

  const expected = effectiveShiftsForSchool(schoolId, record);
  const shifts = state.shift === "TODOS"
    ? expected
    : [state.shift].filter(shift => expected.includes(shift));

  const ndays = daysInMonth(state.month);
  calendar.innerHTML = shifts.length
    ? renderCalendarHalf(schoolId, record, shifts, state.month, 1, Math.min(15, ndays)) +
      (ndays > 15 ? renderCalendarHalf(schoolId, record, shifts, state.month, 16, ndays) : "")
    : `<div class="empty-card">Sem turnos registrados neste mês.</div>`;

  card.dataset.calendarHydrated = "1";
  calendar.classList.add("is-hydrated");
  restoreBulkSelectionInCalendar(calendar);
}

function dehydrateSchoolCalendar(card) {
  if (!card?.isConnected || card.dataset.calendarHydrated !== "1") return;
  const calendar = card.querySelector(".virtual-calendar");
  if (!calendar) return;
  if (calendar.contains(document.activeElement)) return;

  calendar.innerHTML = virtualCalendarPlaceholder();
  calendar.classList.remove("is-hydrated");
  card.dataset.calendarHydrated = "0";
}

function setupCalendarVirtualization() {
  if (calendarObserver) {
    calendarObserver.disconnect();
    calendarObserver = null;
  }

  const cards = $$(".school-card[data-school-id]", $("#schoolList"));
  if (!cards.length) return;

  if (!("IntersectionObserver" in window)) {
    cards.forEach(hydrateSchoolCalendar);
    return;
  }

  calendarObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const card = entry.target;
      if (entry.isIntersecting) {
        hydrateSchoolCalendar(card);
      } else {
        dehydrateSchoolCalendar(card);
      }
    }
  }, {
    root: null,
    rootMargin: VIRTUAL_CALENDAR_MARGIN,
    threshold: 0
  });

  cards.forEach(card => calendarObserver.observe(card));
}

function setMonitorPerformanceMode(enabled) {
  document.body.classList.toggle("monitor-performance-mode", Boolean(enabled));
}

function renderMonitor() {
  if (!$("#schoolList") || $("#appShell")?.hidden) return;
  renderMonthSelect();
  $("#monthTitle").textContent = monthLabel(state.month);
  $("#sourceInfo").textContent = isNativeMonth(state.month) ? "Calendário consultado pelo MFS Companion" : "Histórico no Firestore";
  $("#monthSelect").value = state.month;
  $("#shiftFilter").value = state.shift;
  $("#statusFilter").value = state.status;
  syncCustomSelect($("#monthSelect"));
  syncCustomSelect($("#shiftFilter"));
  syncCustomSelect($("#statusFilter"));
  renderSummary();

  const filtered = Object.entries(state.records)
    .filter(([id, record]) => schoolMatches(id, state.schools[id] || { id, name:id }, record))
    .sort((a,b) => (state.schools[a[0]]?.name || a[0]).localeCompare(state.schools[b[0]]?.name || b[0], "pt-BR"));
  const latest = latestDataDay(state.records, state.month);
  const shiftLabel = state.shift === "TODOS" ? "todos os turnos" : SHIFT_LABELS[state.shift];
  const statusLabel = state.status === "TODOS" ? "todas as situações" : ({enviada:"com frequência",pendente:"pendentes",justificada:"justificadas"}[state.status] || state.status);
  $("#resultMeta").innerHTML = `<span><strong>${filtered.length}</strong> escola${filtered.length === 1 ? "" : "s"}</span><span>${escapeHtml(shiftLabel)}</span><span>${escapeHtml(statusLabel)}</span>${latest ? `<span>dados até o dia <strong>${String(latest).padStart(2,"0")}</strong></span>` : ""}`;

  if (!filtered.length) {
    if (calendarObserver) calendarObserver.disconnect();
    $("#schoolList").innerHTML = `<article class="card empty-card large-empty"><strong>${Object.keys(state.records).length ? "Nenhuma escola encontrada" : "Banco sem dados para este mês"}</strong><span>${Object.keys(state.records).length ? "Ajuste os filtros." : "Sincronize o Monitora pelo MFS Companion para popular este mês."}</span></article>`;
    return;
  }
  $("#schoolList").innerHTML = filtered.map(([id, record]) => renderSchoolCard(id, state.schools[id] || {id,name:id}, record, state.month)).join("");
  setupCalendarVirtualization();
}

function perSchoolCounts(record, shifts) {
  const out = { G:0, R:0, J:0 };
  shifts.forEach(shift => { for (const ch of record?.s?.[shift] || "") if (ch === "B") out.J++; else if (ch in out) out[ch]++; });
  return out;
}

function weekdayShort(month, day) {
  const [year, mo] = month.split("-").map(Number);
  return ["DOM","SEG","TER","QUA","QUI","SEX","SAB"][new Date(year, mo - 1, day).getDay()];
}

function shiftCode(shift) {
  return ({manha:"M",tarde:"T",noite:"N",integral:"I"})[shift] || "?";
}

function renderCalendarHalf(id, record, shifts, month, startDay, endDay) {
  const cols = endDay - startDay + 1;
  const headers = [];
  const days = [];
  for (let day = startDay; day <= endDay; day++) {
    const todayKey = localISODate();
    const isToday = month === todayKey.slice(0,7) && day === Number(todayKey.slice(-2));
    headers.push(`<div class="calendar-day-head ${isToday ? "today-column" : ""}"><span>${weekdayShort(month, day)}</span><strong>${String(day).padStart(2,"0")}</strong>${isToday ? '<i class="today-dot"></i>' : ''}</div>`);
    const chips = shifts.map(shift => {
      const ch = statusChar(record, shift, day);
      const info = STATUS_INFO[ch] || STATUS_INFO["?"];
      const reason = record?.r?.[String(day)]?.[shift] || (ch === "X" ? record?.n?.[String(day)] : "") || (record?.releases?.[String(day)]?.[shift] ? "Liberado para ajuste" : "");
      const title = `${String(day).padStart(2,"0")}/${month.slice(5,7)}/${month.slice(0,4)} · ${SHIFT_LABELS[shift]} · ${info.label}${reason ? ` · ${reason}` : ""}`;
      return `<button class="status-chip ${info.cls}${reason ? " has-reason" : ""}" type="button" data-edit-status="1" data-school-id="${escapeHtml(id)}" data-day="${day}" data-shift="${shift}" data-status-char="${ch}" data-month="${month}" data-selection-key="${escapeHtml(selectionKey(id,day,shift,month))}" title="${escapeHtml(title)}">${shiftCode(shift)}</button>`;
    }).join("");
    days.push(`<div class="calendar-day ${isToday ? "today-column" : ""}">${chips}</div>`);
  }
  return `<div class="calendar-half"><div class="calendar-body"><div class="calendar-header" style="--cols:${cols}">${headers.join("")}</div><div class="calendar-grid" style="--cols:${cols}">${days.join("")}</div></div></div>`;
}

function renderSchoolCard(id, meta, record, month) {
  const expected = effectiveShiftsForSchool(id, record);
  const shifts = state.shift === "TODOS" ? expected : [state.shift].filter(s => expected.includes(s));
  const counts = perSchoolCounts(record, shifts);
  const nonSchool = Object.entries(record?.n || {}).map(([day, reason]) => `${day}: ${reason}`).join(" · ");
  const expectedText = expected.length ? expected.map(shift => SHIFT_LABELS[shift]).join(" · ") : "Nenhum turno esperado";
  return `<article class="card school-card" data-school-id="${escapeHtml(id)}" data-calendar-hydrated="0">
    <header class="school-head"><div class="school-name"><h3>${escapeHtml(meta?.name || id)}</h3><div class="school-meta">${meta?.area ? `<span class="meta-pill">${escapeHtml(meta.area)}</span>` : ""}${meta?.city ? `<span class="meta-pill">${escapeHtml(meta.city)}</span>` : ""}${meta?.inep ? `<span class="meta-pill">INEP ${escapeHtml(meta.inep)}</span>` : ""}<span class="meta-pill expected-shifts-pill" title="Turnos recebidos pelo MFS Companion">Companion: ${escapeHtml(expectedText)}</span></div></div><div class="school-head-actions"><button class="school-profile-button" type="button" data-school-history="${escapeHtml(id)}">Histórico</button><button class="school-profile-button" type="button" data-school-profile="${escapeHtml(id)}">Perfil</button><div class="school-counts"><div class="school-count"><strong>${counts.G}</strong><small>freq.</small></div><div class="school-count"><strong>${counts.R}</strong><small>pend.</small></div><div class="school-count"><strong>${counts.J}</strong><small>just.</small></div></div></div></header>
    <div class="school-calendar virtual-calendar">${virtualCalendarPlaceholder()}</div>
    <div class="school-footer"><span class="hint">${isNativeMonth(month) ? "Clique em M, T, N ou I para ver a situação" : "Clique em M, T, N ou I para editar"}</span><span class="non-school-note" title="${escapeHtml(nonSchool)}">${nonSchool ? `Ocorrências: ${escapeHtml(nonSchool)}` : "Sem ocorrências cadastradas"}</span></div>
  </article>`;
}

function editableRecordForMonth(schoolId, month) {
  if (month === state.month && state.records?.[schoolId]) return state.records[schoolId];
  if (state.schoolHistoryId === schoolId && state.schoolHistoryRecords?.[month]) return state.schoolHistoryRecords[month];
  return null;
}

function openStatusEditor(schoolId, day, shift, month = state.month) {
  const record = editableRecordForMonth(schoolId, month);
  if (!record) return;
  const meta = state.schools[schoolId] || {};
  const ch = statusChar(record, shift, day);
  const reason = record?.r?.[String(day)]?.[shift] || (ch === "X" ? record?.n?.[String(day)] : "") || (record?.releases?.[String(day)]?.[shift] ? "Liberado para ajuste" : "");
  const observed = isNativeMonth(month);
  state.editor = { schoolId, day:Number(day), shift, month, before:ch, observed };
  $("#editorSchool").textContent = meta.name || schoolId;
  $("#editorDate").textContent = `${String(day).padStart(2,"0")}/${month.slice(5,7)}/${month.slice(0,4)}`;
  $("#editorShift").textContent = SHIFT_LABELS[shift] || shift;
  $("#editorTitle").textContent = observed ? "Situação no Monitora" : "Atualizar frequência";
  const status = $("#editorStatus");
  status.querySelector('option[value="B"]').hidden = !observed;
  status.disabled = observed;
  status.value = Object.hasOwn(STATUS_INFO,ch) && ch !== "?" ? ch : ".";
  syncCustomSelect($("#editorStatus"));
  $("#editorReason").value = reason;
  $("#editorReason").readOnly = observed;
  $("#saveEditor").hidden = observed;
  updateEditorHint();
  $("#statusModal").classList.add("open");
  $("#statusModal").setAttribute("aria-hidden","false");
}

function closeStatusEditor() {
  state.editor = null;
  $("#statusModal").classList.remove("open");
  $("#statusModal").setAttribute("aria-hidden","true");
}

function updateEditorHint() {
  if (state.editor?.observed) {
    $("#editorHint").textContent = "O estado é atualizado a cada consulta ao Monitora.";
    return;
  }
  const status = $("#editorStatus")?.value;
  const map = { G:"Marque quando a frequência foi enviada/regularizada.", R:"A escola ficará pendente e poderá aparecer na cobrança diária.", J:"Informe o motivo da justificativa.", X:"Use para dia/turno não letivo.", ".":"Limpa o status deste dia/turno." };
  $("#editorHint").textContent = map[status] || "A observação é opcional.";
}

async function saveStatusEditor() {
  if (!state.editor || state.editor.observed || isNativeMonth(state.editor.month)) return;
  const { schoolId, day, shift, month, before } = state.editor;
  const record = clone(editableRecordForMonth(schoolId, month) || { s:{}, r:{}, n:{} });
  const after = $("#editorStatus").value;
  const reason = $("#editorReason").value.trim();
  setStatusChar(record, shift, day, after, month);
  record.r ||= {};
  if (reason && after !== ".") {
    record.r[String(day)] ||= {};
    record.r[String(day)][shift] = reason;
  } else if (record.r[String(day)]) {
    delete record.r[String(day)][shift];
    if (!Object.keys(record.r[String(day)]).length) delete record.r[String(day)];
  }
  const updates = {
    [`s.${shift}`]: record.s[shift],
    updatedAt: serverTimestamp(),
    updatedBy: state.user.uid,
    source: "manual"
  };
  const reasonPath = `r.${day}.${shift}`;
  updates[reasonPath] = reason && after !== "." ? reason : deleteField();
  try {
    await updateDoc(doc(db, "months", month, "schools", schoolId), updates);
    await setDoc(doc(db, "months", month), { label:monthLabel(month), updatedAt:serverTimestamp(), updatedBy:state.user.uid, lastSource:"manual" }, { merge:true });
    await addDoc(collection(db, "auditLogs"), {
      type:"manual_status",
      schoolId,
      month,
      date:`${month}-${String(day).padStart(2,"0")}`,
      shift,
      before,
      after,
      reason,
      createdAt:serverTimestamp(),
      createdBy:state.user.uid,
      createdByEmail:state.user.email || ""
    });

    // Atualização otimista para a tela em que o técnico está trabalhando.
    if (month === state.month && state.records?.[schoolId]) state.records[schoolId] = clone(record);
    if (state.schoolHistoryId === schoolId && state.schoolHistoryRecords?.[month]) {
      state.schoolHistoryRecords[month] = clone(record);
      renderSchoolHistory();
    }

    const editedDate = `${month}-${String(day).padStart(2,"0")}`;
    closeStatusEditor();
    if ($("#opsDate")?.value === editedDate) renderOpsCenter();
    showToast(`Status atualizado: ${STATUS_INFO[after]?.label || "Sem registro"}.`);
  } catch (error) {
    console.error(error);
    showToast("Não foi possível salvar a alteração no Firestore.");
  }
}














const SAFE_BATCH_SIZE = 5;

/*
  Firestore Security Rules do MFS consultam o perfil do usuário e,
  na criação de registros mensais, também verificam a existência da escola.
  Para não ultrapassar os limites de access calls das Rules, as gravações
  em massa são divididas em lotes pequenos.
*/
async function commitWriteOperationsInChunks(operations, chunkSize = SAFE_BATCH_SIZE) {
  for (let index = 0; index < operations.length; index += chunkSize) {
    const batch = writeBatch(db);
    operations.slice(index, index + chunkSize).forEach(operation => operation(batch));
    await batch.commit();
  }
}















async function buildChargeGroups(date, selectedShift = "TODOS") {
  if (!date) return {groups:[]};
  const month=date.slice(0,7), day=Number(date.slice(-2));
  const records=month===state.month?state.records:await getMonthRecordsOnce(month);
  const groups=new Map();
  Object.entries(records).forEach(([id,record])=>{
    effectiveShiftsForSchool(id, record).forEach(shift=>{
      if ((selectedShift !== "TODOS" && selectedShift !== shift) || !["R","B"].includes(statusChar(record,shift,day))) return;
      const meta=state.schools[id]||{};
      if(!groups.has(id)) groups.set(id,{id,schoolName:meta.name||id,area:meta.area||"",shifts:[],releasedByShift:{}});
      const group=groups.get(id);
      if(!group.shifts.includes(shift)) group.shifts.push(shift);
      group.releasedByShift[shift] = record.releases?.[day]?.[shift];
    });
  });
  return {groups:[...groups.values()].sort((a,b)=>a.schoolName.localeCompare(b.schoolName,"pt-BR"))};
}

function greetingByTime(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "bom dia";
  if (hour >= 12 && hour < 18) return "boa tarde";
  return "boa noite";
}

function naturalShiftText(shifts) {
  const labels = shifts.map(shift => SHIFT_LABELS[shift] || shift);
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return labels.join(" e ");
  return `${labels.slice(0,-1).join(", ")} e ${labels.at(-1)}`;
}

function chargeMessage(group,date) {
  const A = globalThis.MonitoraAttendance;
  const releases = state.nativeSnapshot?.schools?.[group.id]?.releases;
  const pending = group.shifts.map(shift => ({
    date,turn:shiftCode(shift),releasedAt:group.releasedByShift?.[shift]
  }));
  if (isNativeMonth(date.slice(0,7))) {
    return A.reportCharge({name:group.schoolName,releases},{pending});
  }
  const greeting = A.chargeGreeting().toLowerCase();
  const today = localISODate();
  const dateText = date === today ? "a frequência de hoje" : `a frequência do dia ${formatDateBR(date)}`;
  const shiftText = naturalShiftText(group.shifts);
  const shiftPhrase = group.shifts.length === 1 ? `no turno ${shiftText}` : `nos turnos ${shiftText}`;
  const message = `Olá, ${greeting}! Venho comunicar que, ao verificar ${dateText}, identifiquei que ela ainda está pendente no Mobieduca ${shiftPhrase}. Você consegue confirmar para mim se a frequência foi realizada corretamente ou se houve algum problema?`;
  return [message,A.chargeReleaseRequest(pending,releases),"Obrigado!"].filter(Boolean).join("\n\n");
}

function copyText(text) {
  if (navigator.clipboard?.writeText) { navigator.clipboard.writeText(text).then(()=>showToast("Mensagem copiada.")); return; }
  const area=document.createElement("textarea"); area.value=text; document.body.appendChild(area); area.select(); document.execCommand("copy"); area.remove(); showToast("Mensagem copiada.");
}





function pad2(value) { return String(value).padStart(2,"0"); }
function dateKeyFromDate(date) { return `${date.getFullYear()}-${pad2(date.getMonth()+1)}-${pad2(date.getDate())}`; }
function addDaysToDateKey(dateKey, delta) {
  const [y,m,d] = dateKey.split("-").map(Number);
  const dt = new Date(y,m-1,d); dt.setDate(dt.getDate()+delta); return dateKeyFromDate(dt);
}
function minutesOfDay(date = new Date()) { return date.getHours()*60 + date.getMinutes(); }
function hhmmToMinutes(value) { const [h,m] = value.split(":").map(Number); return h*60+m; }
function formatClock(date = new Date()) { return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`; }
function formatLongDate(date = new Date()) { return new Intl.DateTimeFormat("pt-BR",{weekday:"long",day:"2-digit",month:"long",year:"numeric"}).format(date); }






function startAssistantEngine() {
  if (!state.user || !state.profile) return;
  subscribeAssistantSettings();
  subscribeTasks();
  subscribeAssistantEvents();
  tickClock();
  state.clockTimer = setInterval(tickClock,1000);
  refreshAssistantStatus();
  state.assistantRefreshTimer = setInterval(refreshAssistantStatus,5*60*1000);
  checkScheduledAlerts();
  state.alertTimer = setInterval(checkScheduledAlerts,30*1000);
  if ($("#taskDateInput") && !$("#taskDateInput").value) $("#taskDateInput").value = localISODate();
  if ($("#eventDateInput") && !$("#eventDateInput").value) $("#eventDateInput").value = localISODate();
}

function tickClock() {
  const now = new Date();
  const time = formatClock(now);
  const shortDate = `${pad2(now.getDate())}/${pad2(now.getMonth()+1)}/${now.getFullYear()}`;
  if ($("#topClockTime")) $("#topClockTime").textContent = time;
  if ($("#topClockDate")) $("#topClockDate").textContent = shortDate;
  if ($("#assistantClockTime")) $("#assistantClockTime").textContent = time;
  if ($("#assistantClockDate")) $("#assistantClockDate").textContent = formatLongDate(now);
  if ($("#assistantGreeting")) {
    const name = (state.profile?.displayName || state.user?.displayName || "").split(" ")[0];
    $("#assistantGreeting").textContent = `${greetingByTime(now).replace(/^./,c=>c.toUpperCase())}${name ? `, ${name}` : ""}`;
  }
  renderRoutineTimeline();
  renderWaterStatus();
}

function defaultAssistantSettings() {
  return { waterIntervalMinutes:90, lastWaterAt:null };
}

function subscribeAssistantSettings() {
  if (typeof state.unsubAssistantSettings === "function") state.unsubAssistantSettings();
  const ref = doc(db,"users",state.user.uid,"settings","assistant");
  state.unsubAssistantSettings = onSnapshot(ref,snap=>{
    state.assistantSettings = { ...defaultAssistantSettings(), ...(snap.exists()?snap.data():{}) };
    if ($("#waterIntervalSelect")) {
      $("#waterIntervalSelect").value = String(state.assistantSettings.waterIntervalMinutes || 90);
      syncCustomSelect($("#waterIntervalSelect"));
    }
    renderWaterStatus();
  },error=>console.error("Falha nas configurações do assistente:",error));
}

async function saveAssistantSetting(data) {
  await setDoc(doc(db,"users",state.user.uid,"settings","assistant"),{
    ...data, updatedAt:serverTimestamp(), updatedBy:state.user.uid
  },{merge:true});
}

function subscribeTasks() {
  if (typeof state.unsubTasks === "function") state.unsubTasks();
  state.unsubTasks = onSnapshot(collection(db,"users",state.user.uid,"tasks"),snapshot=>{
    const tasks={}; snapshot.forEach(s=>tasks[s.id]={id:s.id,...s.data()}); state.tasks=tasks; renderTasks();
  },error=>console.error("Falha ao carregar tarefas:",error));
}

function taskDueStamp(task) { return `${task.dueDate || "9999-12-31"}T${task.dueTime || "23:59"}`; }
function renderTasks() {
  if (!$("#taskList")) return;
  const nowStamp = `${localISODate()}T${pad2(new Date().getHours())}:${pad2(new Date().getMinutes())}`;
  const tasks = Object.values(state.tasks).sort((a,b)=>Number(a.done)-Number(b.done) || taskDueStamp(a).localeCompare(taskDueStamp(b)));
  const openCount = tasks.filter(t=>!t.done).length;
  $("#taskCount").textContent = String(openCount);
  $("#taskList").innerHTML = tasks.length ? tasks.map(task=>{
    const overdue=!task.done && taskDueStamp(task)<nowStamp;
    return `<div class="task-item ${task.done?"done":""}"><button class="task-check" type="button" data-task-toggle="${task.id}" title="${task.done?"Reabrir":"Concluir"}">${task.done?"✓":""}</button><div class="task-copy"><strong>${escapeHtml(task.title||"Tarefa")}</strong><small class="${overdue?"task-overdue":""}">${task.dueDate?formatDateBR(task.dueDate):"Sem data"}${task.dueTime?` · ${task.dueTime}`:""}${overdue?" · ATRASADA":""}</small></div><button class="task-delete" type="button" data-task-delete="${task.id}" title="Excluir">×</button></div>`;
  }).join("") : `<div class="assistant-loading">Nenhuma tarefa aberta. Bom sinal.</div>`;
}

async function addTask() {
  const title=$("#taskTitleInput")?.value.trim(); if(!title){showToast("Digite uma tarefa.");return;}
  const dueDate=$("#taskDateInput")?.value||""; const dueTime=$("#taskTimeInput")?.value||"";
  await addDoc(collection(db,"users",state.user.uid,"tasks"),{title,dueDate,dueTime,done:false,createdAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:state.user.uid});
  $("#taskTitleInput").value=""; showToast("Tarefa adicionada ao Assistente.");
}
async function toggleTask(taskId){const task=state.tasks[taskId];if(!task)return;await updateDoc(doc(db,"users",state.user.uid,"tasks",taskId),{done:!task.done,updatedAt:serverTimestamp(),updatedBy:state.user.uid});}
async function deleteTaskById(taskId){await deleteDoc(doc(db,"users",state.user.uid,"tasks",taskId));}

function workRoutineFor(date=new Date()) {
  const friday=date.getDay()===5;
  return [
    {time:"09:30",title:"Pausa de 10 minutos",detail:"Retorno às 09:40",key:"break-morning"},
    {time:"12:20",title:"Almoço",detail:"Intervalo de almoço",key:"lunch"},
    {time:"13:20",title:"Volta do almoço",detail:"Retomar atendimentos e monitoramento",key:"lunch-return"},
    {time:"15:00",title:"Pausa de 10 minutos",detail:"Retorno às 15:10",key:"break-afternoon"},
    {time:friday?"16:20":"17:20",title:"Fim do expediente",detail:friday?"Sexta-feira · saída às 16:20":"Saída às 17:20",key:"end-work"}
  ];
}
function renderRoutineTimeline(){if(!$("#routineTimeline"))return;const now=minutesOfDay();const items=workRoutineFor();$("#routineTimeline").innerHTML=items.map((item,i)=>{const t=hhmmToMinutes(item.time);const next=items.find(x=>hhmmToMinutes(x.time)>=now);return `<div class="routine-item ${next===item?"current":""}"><span class="routine-time">${item.time}</span><i class="routine-dot"></i><div class="routine-copy"><strong>${item.title}</strong><small>${item.detail}</small></div></div>`}).join("");}

function notifyUser(title,body){showToast(body||title);if("Notification" in window && Notification.permission==="granted"){try{new Notification(title,{body,icon:""});}catch{}}}
async function requestBrowserNotifications(){if(!("Notification" in window)){showToast("Este navegador não oferece notificações Web.");return;}const result=await Notification.requestPermission();showToast(result==="granted"?"Notificações ativadas.":"Notificações não foram autorizadas.");}

function waterDueInfo(){const interval=Number(state.assistantSettings?.waterIntervalMinutes||90);const last=state.assistantSettings?.lastWaterAt?new Date(state.assistantSettings.lastWaterAt):null;const now=new Date();if(!last)return{due:true,next:null,minutes:0};const next=new Date(last.getTime()+interval*60000);return{due:now>=next,next,minutes:Math.max(0,Math.ceil((next-now)/60000))};}
function renderWaterStatus(){if(!$("#waterStatusText"))return;const info=waterDueInfo();if(info.due){$("#waterStatusText").textContent="Hora de beber água. Registre quando beber para reiniciar o lembrete.";}else{$("#waterStatusText").textContent=`Próximo lembrete em aproximadamente ${info.minutes} min · ${pad2(info.next.getHours())}:${pad2(info.next.getMinutes())}.`;}}
async function registerWater(){await saveAssistantSetting({lastWaterAt:new Date().toISOString(),waterIntervalMinutes:Number($("#waterIntervalSelect").value||90)});showToast("Água registrada. Próximo lembrete programado.");}

function sessionAlertKey(key,time,date=localISODate()){return `mfs-alert:${date}:${key}:${time}`;}
function checkScheduledAlerts(){if(!state.user||!state.profile)return;const now=new Date();const hm=`${pad2(now.getHours())}:${pad2(now.getMinutes())}`;for(const slot of [{time:"08:00",label:"Sincronize o Monitora para iniciar o dia"},{time:"12:05",label:"Atualize Manhã e Integral no Companion"},{time:"15:35",label:"Atualize o turno da Tarde no Companion"}]){if(hm===slot.time){const k=sessionAlertKey(`sync-${slot.time}`,slot.time);if(!sessionStorage.getItem(k)){sessionStorage.setItem(k,"1");notifyUser("MFS · Companion",slot.label);}}}for(const item of workRoutineFor(now)){if(hm!==item.time)continue;const key=sessionAlertKey(item.key,item.time);if(sessionStorage.getItem(key))continue;sessionStorage.setItem(key,"1");notifyUser(`MFS · ${item.title}`,item.detail);}const water=waterDueInfo();if(water.due){const bucket=Math.floor(Date.now()/(30*60*1000));const key=`mfs-water:${bucket}`;if(!sessionStorage.getItem(key)){sessionStorage.setItem(key,"1");notifyUser("MFS · Hora da água","Reserve um minuto para beber água e depois registre no Assistente.");}}checkTaskAlerts();}
function checkTaskAlerts(){const now=new Date();const today=localISODate();const hm=`${pad2(now.getHours())}:${pad2(now.getMinutes())}`;Object.values(state.tasks).forEach(task=>{if(task.done||task.dueDate!==today||!task.dueTime||task.dueTime!==hm)return;const key=sessionAlertKey(`task-${task.id}`,hm);if(sessionStorage.getItem(key))return;sessionStorage.setItem(key,"1");notifyUser("MFS · Tarefa agora",task.title||"Você tem uma tarefa agendada.");});}

async function refreshAssistantStatus(){
  if(!state.user||!state.profile)return;
  try{
    const today=localISODate();
    const yesterday=addDaysToDateKey(today,-1);
    const [todayRecords,yesterdayRecords]=await Promise.all([getMonthRecordsOnce(today.slice(0,7)),getMonthRecordsOnce(yesterday.slice(0,7))]);
    const shiftReading=(records,date,shift)=>{
      const day=Number(date.slice(-2));
      const values=Object.entries(records).filter(([id,record])=>effectiveShiftsForSchool(id,record).includes(shift))
        .map(([,record])=>statusChar(record,shift,day));
      return {
        pending:values.filter(value=>value==="R" || value==="B").length,
        unread:isNativeMonth(date.slice(0,7)) && (!values.length || values.includes(".")
          || Object.values(state.nativeSnapshot?.run?.outcomes || {}).some(outcome=>outcome.error))
      };
    };
    const latest=latestSyncRun();const latestMs=syncRunMillis(latest);const ageMinutes=latestMs?Math.max(0,Math.floor((Date.now()-latestMs)/60000)):null;const syncedToday=!!latest&&String(latest.rangeEnd||latest.date||"")>=today;const now=minutesOfDay();
    const checks=[
      {kind:"sync",label:"Sincronização Monitora",due:"08:00",done:syncedToday&&ageMinutes!==null&&ageMinutes<=180,overdue:!syncedToday||ageMinutes===null||ageMinutes>180,detail:latestMs?`Última sincronização há ${ageMinutes} min`:"Nenhuma sincronização registrada"},
      {kind:"shift",date:yesterday,shift:"noite",label:"Noite de ontem",due:"08:00",...shiftReading(yesterdayRecords,yesterday,"noite")},
      {kind:"shift",date:today,shift:"manha",label:"Manhã",due:"12:00",...shiftReading(todayRecords,today,"manha")},
      {kind:"shift",date:today,shift:"integral",label:"Integral",due:"12:00",...shiftReading(todayRecords,today,"integral")},
      {kind:"shift",date:today,shift:"tarde",label:"Tarde",due:"15:30",...shiftReading(todayRecords,today,"tarde")}
    ].map(item=>item.kind==="sync"?item:{...item,done:item.pending===0&&!item.unread,overdue:item.pending>0&&now>=hhmmToMinutes(item.due),detail:item.pending?item.pending+" escola(s) com ajuste pendente":item.unread?"Leitura incompleta":"Sem pendências"});
    state.assistantOps=checks;renderAssistantChecklist();await renderCalendarAlerts();updateAssistantNextAction();
  }catch(error){console.error("Falha ao atualizar Assistente:",error);}
}
function renderAssistantChecklist(){if(!$("#assistantChecklist"))return;const items=state.assistantOps||[];$("#assistantChecklist").innerHTML=items.map(item=>{const cls=item.done?"done":item.overdue?"pending":"wait";const icon=item.done?"✓":item.overdue?"!":"◷";const text=item.kind==="sync"?(item.done?"Atualizado":"Sincronizar"):(item.pending?`${item.pending} pend.`:item.unread?"Sem leitura":"Concluído");const sub=item.kind==="sync"?item.detail:`${item.date===localISODate()?"Hoje":formatDateBR(item.date)} · ${item.detail} · referência ${item.due}`;return `<div class="assistant-check-item"><span class="assistant-check-icon ${cls}">${icon}</span><div class="assistant-check-copy"><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(sub)}</small></div><span class="assistant-check-badge">${escapeHtml(text)}</span></div>`}).join("");}
function updateAssistantNextAction(){const now=minutesOfDay();const items=state.assistantOps||[];const sync=items.find(i=>i.kind==="sync");const overdue=items.filter(i=>i.kind==="shift"&&i.overdue&&i.pending>0);let title="Rotina em dia",sub="O Companion está atualizado e não há cobrança vencida agora.";if(sync?.overdue){title="Sincronizar o Monitora";sub="O Assistente precisa de uma sincronização recente para trabalhar com a situação real das escolas.";}else if(overdue.length){const total=overdue.reduce((sum,item)=>sum+(item.pending||0),0);title=`${total} pendência(s) para cobrança`;sub=`Prioridade: ${overdue.map(x=>`${x.label} (${x.pending})`).join(" · ")}. Abra a Central operacional.`;}else{const nextRoutine=workRoutineFor().filter(i=>hhmmToMinutes(i.time)>now).sort((a,b)=>hhmmToMinutes(a.time)-hhmmToMinutes(b.time))[0];if(nextRoutine){title=`${nextRoutine.time} · ${nextRoutine.title}`;sub=nextRoutine.detail;}}if($("#assistantNextAction"))$("#assistantNextAction").innerHTML=`<span>Próxima ação</span><strong>${escapeHtml(title)}</strong>`;if($("#assistantNextText"))$("#assistantNextText").textContent=sub;if($("#assistantTopText"))$("#assistantTopText").textContent=sync?.overdue?"Sincronizar Monitora":overdue.length?`${overdue.reduce((s,x)=>s+(x.pending||0),0)} pendência(s)`:"Assistente";if($("#assistantTopSub"))$("#assistantTopSub").textContent=title;}

function subscribeAssistantEvents(){if(typeof state.unsubAssistantEvents==="function")state.unsubAssistantEvents();state.unsubAssistantEvents=onSnapshot(collection(db,"assistantEvents"),snapshot=>{const events={};snapshot.forEach(s=>events[s.id]={id:s.id,...s.data()});state.assistantEvents=events;renderCalendarAlerts();},error=>console.error("Falha ao carregar eventos:",error));}
async function addAssistantEvent(){if(!isAdmin())return;const title=$("#eventTitleInput")?.value.trim(),date=$("#eventDateInput")?.value,time=$("#eventTimeInput")?.value||"";if(!title||!date){showToast("Informe título e data do evento.");return;}await addDoc(collection(db,"assistantEvents"),{title,date,time,active:true,createdAt:serverTimestamp(),createdBy:state.user.uid,updatedAt:serverTimestamp(),updatedBy:state.user.uid});$("#eventTitleInput").value="";showToast("Evento compartilhado adicionado.");}
async function renderCalendarAlerts(){if(!$("#calendarAlerts"))return;const today=localISODate();const tomorrow=addDaysToDateKey(today,1);const relevant=Object.values(state.assistantEvents).filter(e=>e.active!==false&&[today,tomorrow].includes(e.date)).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time));let occurrenceRows=[];try{const month=today.slice(0,7);const records=month===state.month?state.records:await getMonthRecordsOnce(month);const day=String(Number(today.slice(-2)));const grouped=new Map();Object.entries(records).forEach(([id,record])=>{const reason=record?.n?.[day];if(reason){const key=reason;if(!grouped.has(key))grouped.set(key,[]);grouped.get(key).push(state.schools[id]?.name||id);}});occurrenceRows=[...grouped.entries()].map(([reason,schools])=>({title:reason,date:today,time:"",detail:`${schools.length} escola(s) com ocorrência no calendário`}));}catch{}const all=[...relevant.map(e=>({...e,detail:e.detail||"Evento compartilhado"})),...occurrenceRows];$("#calendarAlerts").innerHTML=all.length?all.map(e=>`<div class="calendar-alert"><strong>${escapeHtml(e.title)}</strong><span>${e.date===today?"Hoje":"Amanhã"}${e.time?` · ${e.time}`:""} · ${escapeHtml(e.detail||"")}</span></div>`).join(""):`<div class="assistant-loading">Nenhum evento ou ocorrência relevante para hoje e amanhã.</div>`;}

function selectionKey(schoolId,day,shift,month=state.month){return `${month}|${schoolId}|${day}|${shift}`;}
function selectPendingChip(button){
  if(button?.dataset.statusChar!=="R")return;
  const month=button.dataset.month||state.month;
  const key=button.dataset.selectionKey||selectionKey(button.dataset.schoolId,button.dataset.day,button.dataset.shift,month);
  state.bulkSelection.set(key,{schoolId:button.dataset.schoolId,day:Number(button.dataset.day),shift:button.dataset.shift,month});
  button.classList.add("bulk-selected");
}
function clearBulkSelection(){state.bulkSelection.clear();$$('.status-chip.bulk-selected').forEach(el=>el.classList.remove('bulk-selected'));if($("#bulkActionBar"))$("#bulkActionBar").hidden=true;document.body.classList.remove("bulk-selecting");}
function updateBulkBar(){const count=state.bulkSelection.size;if(!$("#bulkActionBar"))return;$("#bulkActionBar").hidden=!count;const months=new Set([...state.bulkSelection.values()].map(x=>x.month));$("#bulkCount").textContent=`${count} pendência${count===1?"":"s"} selecionada${count===1?"":"s"}${months.size>1?` · ${months.size} meses`:""}`;}
function beginPendingDrag(event,button){if(event.button!==0||button.dataset.statusChar!=="R")return;event.preventDefault();const month=button.dataset.month||state.month;const startKey=button.dataset.selectionKey||selectionKey(button.dataset.schoolId,button.dataset.day,button.dataset.shift,month);clearBulkSelection();state.dragSelection={active:true,moved:false,startKey};selectPendingChip(button);document.body.classList.add("bulk-selecting");}
function movePendingDrag(button){if(!state.dragSelection?.active||button.dataset.statusChar!=="R")return;const month=button.dataset.month||state.month;const key=button.dataset.selectionKey||selectionKey(button.dataset.schoolId,button.dataset.day,button.dataset.shift,month);if(key!==state.dragSelection.startKey)state.dragSelection.moved=true;selectPendingChip(button);}
function finishPendingDrag(){if(!state.dragSelection?.active)return;const moved=state.dragSelection.moved;state.dragSelection=null;document.body.classList.remove("bulk-selecting");if(moved){state.suppressStatusClickUntil=Date.now()+350;updateBulkBar();}else{clearBulkSelection();}}

function bulkChargeMessages() {
  const A = globalThis.MonitoraAttendance;
  const groups = new Map();
  for (const {schoolId,month,day,shift} of state.bulkSelection.values()) {
    if (!groups.has(schoolId)) groups.set(schoolId,{dates:new Map(),pending:[]});
    const group = groups.get(schoolId);
    const date = month + "-" + pad2(day);
    if (!group.dates.has(date)) group.dates.set(date,[]);
    group.dates.get(date).push(shift);
    const record = editableRecordForMonth(schoolId,month);
    group.pending.push({date,turn:shiftCode(shift),releasedAt:record?.releases?.[day]?.[shift]});
  }
  const greeting = A.chargeGreeting().toLowerCase();
  const today = localISODate();
  return [...groups].map(([schoolId,group]) => {
    const name = state.schools[schoolId]?.name || schoolId;
    const pieces = [...group.dates].sort(([a],[b]) => a.localeCompare(b)).map(([date,shifts]) =>
      `${date === today ? "hoje" : formatDateBR(date)} (${naturalShiftText(shifts)})`);
    const datesText = pieces.length < 3 ? pieces.join(" e ") : pieces.slice(0,-1).join(", ") + " e " + pieces.at(-1);
    const message = `Olá, ${greeting}! Ao revisar as frequências da ${name}, verifiquei que ainda existem pendências no Mobieduca em ${datesText}. Você consegue confirmar para mim se essas frequências foram realizadas corretamente ou se houve algum problema?`;
    const releases = state.nativeSnapshot?.schools?.[schoolId]?.releases;
    return [message,A.chargeReleaseRequest(group.pending,releases),"Obrigado!"].filter(Boolean).join("\n\n");
  });
}
function copyBulkCharges(){const messages=bulkChargeMessages();if(!messages.length)return;copyText(messages.join("\n\n--------------------\n\n"));showToast(`${messages.length} cobrança(s) gerada(s) a partir da seleção.`);}

async function applyBulkStatus(){
  if(!state.bulkSelection.size)return;
  const after=$("#bulkStatusSelect").value;
  const reason=$("#bulkReasonInput").value.trim();
  const selectedItems=[...state.bulkSelection.values()];
  if (selectedItems.some(item => isNativeMonth(item.month))) {
    showToast("Use Relatório e ajustes na escola para registrar as liberações deste calendário.");
    return;
  }
  const grouped=new Map();
  for(const item of selectedItems){
    const key=`${item.month}|${item.schoolId}`;
    if(!grouped.has(key))grouped.set(key,{month:item.month,schoolId:item.schoolId,items:[]});
    grouped.get(key).items.push(item);
  }
  const operations=[];
  const optimistic=[];
  for(const {month,schoolId,items} of grouped.values()){
    const current=clone(editableRecordForMonth(schoolId,month)||{s:{},r:{},n:{}});
    current.r ||= {};
    for(const item of items){
      setStatusChar(current,item.shift,item.day,after,month);
      current.r[String(item.day)] ||= {};
      if(reason&&after!==".")current.r[String(item.day)][item.shift]=reason;
      else delete current.r[String(item.day)][item.shift];
      if(!Object.keys(current.r[String(item.day)]).length)delete current.r[String(item.day)];
    }
    optimistic.push({month,schoolId,record:clone(current)});
    operations.push(batch=>batch.set(doc(db,"months",month,"schools",schoolId),{
      schoolId,month,s:current.s||{},r:current.r||{},n:current.n||{},source:"bulk_manual",updatedAt:serverTimestamp(),updatedBy:state.user.uid
    },{merge:true}));
  }
  try{
    await commitWriteOperationsInChunks(operations);
    const months=[...new Set(selectedItems.map(item=>item.month))].sort();
    await addDoc(collection(db,"auditLogs"),{type:"bulk_status",months,count:selectedItems.length,after,reason,createdAt:serverTimestamp(),createdBy:state.user.uid,createdByEmail:state.user.email||""});
    for(const item of optimistic){
      if(item.month===state.month&&state.records?.[item.schoolId])state.records[item.schoolId]=clone(item.record);
      if(state.schoolHistoryId===item.schoolId&&state.schoolHistoryRecords?.[item.month])state.schoolHistoryRecords[item.month]=clone(item.record);
    }
    clearBulkSelection();
    if($("#view-school")?.classList.contains("active"))renderSchoolHistory();
    else renderMonitor();
    showToast(`Alteração em massa aplicada em ${selectedItems.length} registro(s).`);
  }catch(error){console.error(error);showToast("Não foi possível aplicar a alteração em massa.");}
}

function syncRunChangeRows(){const rows=[];for(const run of state.syncRuns||[]){for(const change of Array.isArray(run.changes)?run.changes:[])rows.push({...change,_run:run,_time:syncRunMillis(run)});}return rows.sort((a,b)=>b._time-a._time||String(b.date).localeCompare(String(a.date)));}
async function opsDataForDate(date){const month=date.slice(0,7),day=Number(date.slice(-2));const records=month===state.month?state.records:await getMonthRecordsOnce(month);const statusGroups={R:new Map(),G:new Map(),J:new Map()};const isToday=date===localISODate();Object.entries(records).forEach(([id,record])=>{const meta=state.schools[id]||{};const baseShifts=isToday?effectiveShiftsForSchool(id,record):recordShifts(record);const shifts=baseShifts.filter(shift=>state.opsShift==="TODOS"||shift===state.opsShift);for(const shift of shifts){const observed=statusChar(record,shift,day);const ch=observed==="B"?"J":observed;if(!statusGroups[ch])continue;if(!statusGroups[ch].has(id))statusGroups[ch].set(id,{id,schoolName:meta.name||id,area:meta.area||"",shifts:[]});statusGroups[ch].get(id).shifts.push(shift);}});const sortMap=map=>[...map.values()].sort((a,b)=>a.schoolName.localeCompare(b.schoolName,"pt-BR"));return{records,pending:sortMap(statusGroups.R),done:sortMap(statusGroups.G),justified:sortMap(statusGroups.J)};}
function renderKanbanCards(groups,status,date){if(!groups.length)return `<div class="kanban-empty">Nenhuma escola nesta coluna.</div>`;return groups.map(group=>`<article class="kanban-card ${status}"><div class="kanban-card-main"><strong>${escapeHtml(group.schoolName)}</strong><small>${escapeHtml(group.area||"")}</small><div class="charge-shifts">${group.shifts.map(shift=>`<span class="charge-shift">${escapeHtml(SHIFT_LABELS[shift])}</span>`).join("")}</div></div><div class="kanban-card-actions">${status==="pending"?`<button class="mini-button approve" type="button" data-ops-charge-school="${escapeHtml(group.id)}">Cobrar</button>`:""}<button class="mini-button" type="button" data-school-profile="${escapeHtml(group.id)}">Perfil</button></div></article>`).join("");}
function renderOpsCharges(groups,date){state.opsChargeGroups=groups;if($("#opsChargeTitle"))$("#opsChargeTitle").textContent=`Cobranças de ${formatDateBR(date)}`;if($("#opsChargeSubtitle"))$("#opsChargeSubtitle").textContent=groups.length?`${groups.length} escola(s) com pendência na situação atual do Companion.`:"Nenhuma escola pendente nesta data/filtro.";if($("#copyAllOpsCharges"))$("#copyAllOpsCharges").disabled=!groups.length;$$('[data-ops-charge-view]').forEach(button=>button.classList.toggle("active",button.dataset.opsChargeView===state.opsChargeView));const list=$("#opsChargeList");if(!list)return;list.className=`charge-list charge-view-${state.opsChargeView}`;if(!groups.length){list.innerHTML=`<div class="empty-preview small-empty"><strong>Sem cobranças</strong><span>Sem pendências entre os registros consultados.</span></div>`;return;}if(state.opsChargeView==="list")list.innerHTML=`<div class="charge-table-wrap"><table class="charge-table"><thead><tr><th>Escola</th><th>Área/GRE</th><th>Turnos</th><th></th></tr></thead><tbody>${groups.map((group,index)=>`<tr><td><strong>${escapeHtml(group.schoolName)}</strong></td><td>${escapeHtml(group.area||"—")}</td><td><div class="charge-shifts">${group.shifts.map(shift=>`<span class="charge-shift">${escapeHtml(SHIFT_LABELS[shift])}</span>`).join("")}</div></td><td><button class="charge-copy" type="button" data-ops-charge-index="${index}">Copiar mensagem</button></td></tr>`).join("")}</tbody></table></div>`;else list.innerHTML=groups.map((group,index)=>`<article class="charge-item charge-card-item"><div class="charge-card-icon">!</div><div class="charge-card-copy"><h3>${escapeHtml(group.schoolName)}</h3><p>${escapeHtml(group.area||"")}</p><div class="charge-shifts">${group.shifts.map(shift=>`<span class="charge-shift">${escapeHtml(SHIFT_LABELS[shift])}</span>`).join("")}</div></div><button class="charge-copy" type="button" data-ops-charge-index="${index}">Copiar mensagem</button></article>`).join("");}
function renderOpsLogs(date){
  const all=syncRunChangeRows().filter(change=>change.date===date&&(state.opsShift==="TODOS"||change.shift===state.opsShift));
  if($("#syncLogCount"))$("#syncLogCount").textContent=String(all.length);
  const list=$("#syncLogList");if(!list)return;
  if(!all.length){list.innerHTML=`<div class="assistant-loading">Nenhuma mudança registrada pelo Companion para esta data/filtro.</div>`;return;}
  const row=change=>`<div class="sync-log-item"><span class="sync-log-status ${STATUS_INFO[change.after]?.cls||"blank"}">${STATUS_INFO[change.after]?.short||"•"}</span><div><strong>${escapeHtml(changeLogMessage(change))}</strong><small>${escapeHtml(companionStatusLabel(change.before))} → ${escapeHtml(companionStatusLabel(change.after))}${change.reason?` · ${escapeHtml(change.reason)}`:""}</small></div></div>`;
  if(state.opsShift!=="TODOS"){list.innerHTML=all.slice(0,300).map(row).join("");return;}
  const groups=SHIFT_ORDER.map(shift=>({shift,rows:all.filter(change=>change.shift===shift)})).filter(group=>group.rows.length);
  list.innerHTML=groups.map(group=>`<section class="sync-log-shift-group"><header><strong>${escapeHtml(SHIFT_LABELS[group.shift])}</strong><span>${group.rows.length} alteração(ões)</span></header>${group.rows.slice(0,120).map(row).join("")}</section>`).join("");
}
async function renderOpsCenter(){if(!$("#view-ops")||!state.profile)return;const date=$("#opsDate")?.value||state.opsDate||localISODate();state.opsDate=date;state.opsShift=$("#opsShift")?.value||state.opsShift||"TODOS";try{const data=await opsDataForDate(date);$("#opsPendingCount").textContent=String(data.pending.length);$("#opsDoneCount").textContent=String(data.done.length);$("#opsJustifiedCount").textContent=String(data.justified.length);$("#opsPendingList").innerHTML=renderKanbanCards(data.pending,"pending",date);$("#opsDoneList").innerHTML=renderKanbanCards(data.done,"done",date);$("#opsJustifiedList").innerHTML=renderKanbanCards(data.justified,"justified",date);const latest=latestSyncRun(),age=latest?Math.max(0,Math.floor((Date.now()-syncRunMillis(latest))/60000)):null;$("#opsSummary").innerHTML=`<article class="card ops-stat"><span>Pendentes</span><strong>${data.pending.length}</strong></article><article class="card ops-stat"><span>Concluídas</span><strong>${data.done.length}</strong></article><article class="card ops-stat"><span>Justificadas</span><strong>${data.justified.length}</strong></article><article class="card ops-stat"><span>Último sync</span><strong>${age===null?"—":age<1?"agora":`${age}m`}</strong></article>`;renderOpsCharges((await buildChargeGroups(date,state.opsShift)).groups,date);renderOpsLogs(date);}catch(error){console.error("Central operacional:",error);showToast("Não foi possível montar a Central operacional.");}}
function copyAllOpsCharges(){const date=$("#opsDate")?.value||localISODate();if(!state.opsChargeGroups.length)return;copyText(state.opsChargeGroups.map(group=>chargeMessage(group,date)).join("\n\n--------------------\n\n"));}

function onlyDigits(value){return String(value||"").replace(/\D/g,"");}
function openWhatsapp(phone){const digits=onlyDigits(phone);if(!digits){showToast("Informe um número de WhatsApp.");return;}window.open(`https://wa.me/${digits}`,"_blank","noopener,noreferrer");}
function bytesToBase64(bytes){let binary="";bytes.forEach(b=>binary+=String.fromCharCode(b));return btoa(binary);}
function base64ToBytes(value){const binary=atob(value);return Uint8Array.from(binary,c=>c.charCodeAt(0));}
async function deriveVaultKey(passphrase,salt){const enc=new TextEncoder();const material=await crypto.subtle.importKey("raw",enc.encode(passphrase),"PBKDF2",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:250000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);}
async function encryptVaultPayload(payload,passphrase){const salt=crypto.getRandomValues(new Uint8Array(16));const iv=crypto.getRandomValues(new Uint8Array(12));const key=await deriveVaultKey(passphrase,salt);const data=new TextEncoder().encode(JSON.stringify(payload));const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,data));return{version:1,salt:bytesToBase64(salt),iv:bytesToBase64(iv),ciphertext:bytesToBase64(cipher)};}
async function decryptVaultPayload(secret,passphrase){const salt=base64ToBytes(secret.salt),iv=base64ToBytes(secret.iv),cipher=base64ToBytes(secret.ciphertext);const key=await deriveVaultKey(passphrase,salt);const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv},key,cipher);return JSON.parse(new TextDecoder().decode(clear));}
async function unlockVault(){const configRef=doc(db,"vault","config");const snap=await getDoc(configRef);if(!snap.exists()){if(!isAdmin()){showToast("O cofre ainda não foi inicializado por um administrador.");return false;}const pass=prompt("Crie a senha mestre do cofre MFS. Ela NÃO será salva. Use uma senha forte e compartilhe somente com técnicos autorizados.");if(!pass||pass.length<10){showToast("Use uma senha mestre com pelo menos 10 caracteres.");return false;}const confirmPass=prompt("Digite novamente a mesma senha mestre para confirmar:");if(pass!==confirmPass){showToast("As senhas não coincidem.");return false;}const verifier=await encryptVaultPayload({ok:true,label:"MFS_VAULT"},pass);await setDoc(configRef,{...verifier,createdAt:serverTimestamp(),createdBy:state.user.uid,updatedAt:serverTimestamp(),updatedBy:state.user.uid});state.vaultPassphrase=pass;showToast("Cofre inicializado e desbloqueado nesta sessão.");return true;}const pass=prompt("Senha mestre do cofre MFS:");if(!pass)return false;try{const result=await decryptVaultPayload(snap.data(),pass);if(!result?.ok)throw new Error("invalid");state.vaultPassphrase=pass;showToast("Cofre desbloqueado nesta sessão.");return true;}catch{showToast("Senha mestre incorreta.");return false;}}

async function openSchoolProfile(schoolId){const meta=state.schools[schoolId]||{};schoolId=meta.catalogId||schoolId;if(state.nativeProjection&&!state.schoolCatalog[schoolId]){showToast("A escola ainda não tem cadastro compartilhado no Firebase.");return;}state.schoolProfileId=schoolId;$("#profileSchoolName").textContent=meta.name||schoolId;$("#profileSchoolMeta").textContent=[meta.area,meta.city,meta.inep?`INEP ${meta.inep}`:""].filter(Boolean).join(" · ");const [profileSnap,secretSnap]=await Promise.all([getDoc(doc(db,"schoolProfiles",schoolId)),getDoc(doc(db,"schoolSecrets",schoolId))]);const profile=profileSnap.exists()?profileSnap.data():{};state.schoolProfileData=profile;$("#profileDirectorName").value=profile.directorName||"";$("#profileDirectorPhone").value=profile.directorPhone||"";$("#profileOperatorName").value=profile.operatorName||"";$("#profileOperatorPhone").value=profile.operatorPhone||"";$("#profileAnyDesk").value=profile.anydeskId||"";$("#profileNotes").value=profile.notes||"";state.schoolCredentials=[];if(secretSnap.exists()&&state.vaultPassphrase){try{const payload=await decryptVaultPayload(secretSnap.data(),state.vaultPassphrase);state.schoolCredentials=Array.isArray(payload.credentials)?payload.credentials:[];}catch{state.vaultPassphrase=null;}}renderCredentials();updateVaultStatus();$("#schoolProfileModal").classList.add("open");$("#schoolProfileModal").setAttribute("aria-hidden","false");}
function closeSchoolProfile(){state.schoolProfileId=null;$("#schoolProfileModal").classList.remove("open");$("#schoolProfileModal").setAttribute("aria-hidden","true");}
function updateVaultStatus(){if(!$("#vaultStatusText"))return;$("#vaultStatusText").textContent=state.vaultPassphrase?"Cofre desbloqueado nesta sessão":"Cofre bloqueado";$("#unlockVaultButton").textContent=state.vaultPassphrase?"Desbloqueado":"Desbloquear cofre";}
function renderCredentials(){if(!$("#credentialList"))return;$("#credentialList").innerHTML=state.schoolCredentials.length?state.schoolCredentials.map((cred,index)=>`<div class="credential-row" data-cred-index="${index}"><div class="credential-grid"><input data-cred-field="name" value="${escapeHtml(cred.name||"")}" placeholder="Plataforma" /><input data-cred-field="url" value="${escapeHtml(cred.url||"")}" placeholder="https://..." /><input data-cred-field="username" value="${escapeHtml(cred.username||"")}" placeholder="Login" /><input data-cred-field="password" type="password" value="${escapeHtml(cred.password||"")}" placeholder="Senha" /><button class="credential-action credential-remove" type="button" data-remove-credential="${index}">×</button></div><div class="credential-copy-row"><button class="credential-action" type="button" data-open-credential="${index}">Abrir</button><button class="credential-action" type="button" data-copy-user="${index}">Copiar login</button><button class="credential-action" type="button" data-copy-pass="${index}">Copiar senha</button></div></div>`).join(""):`<div class="assistant-loading">${state.vaultPassphrase?"Nenhum acesso cadastrado para esta escola.":"Desbloqueie o cofre para visualizar ou cadastrar acessos."}</div>`;}
function syncCredentialDraftFromDom(){const rows=$$("#credentialList .credential-row");if(!rows.length)return;state.schoolCredentials=rows.map(row=>({name:row.querySelector('[data-cred-field="name"]')?.value.trim()||"",url:row.querySelector('[data-cred-field="url"]')?.value.trim()||"",username:row.querySelector('[data-cred-field="username"]')?.value||"",password:row.querySelector('[data-cred-field="password"]')?.value||""}));}
async function ensureVaultForProfile(){if(state.vaultPassphrase)return true;const ok=await unlockVault();if(ok&&state.schoolProfileId){const snap=await getDoc(doc(db,"schoolSecrets",state.schoolProfileId));if(snap.exists()){try{const payload=await decryptVaultPayload(snap.data(),state.vaultPassphrase);state.schoolCredentials=Array.isArray(payload.credentials)?payload.credentials:[];}catch{showToast("Não foi possível abrir os acessos desta escola.");return false;}}renderCredentials();updateVaultStatus();return true;}return false;}
async function saveSchoolProfile(){const schoolId=state.schoolProfileId;if(!schoolId)return;syncCredentialDraftFromDom();const profile={schoolId,directorName:$("#profileDirectorName").value.trim(),directorPhone:$("#profileDirectorPhone").value.trim(),operatorName:$("#profileOperatorName").value.trim(),operatorPhone:$("#profileOperatorPhone").value.trim(),anydeskId:$("#profileAnyDesk").value.trim(),notes:$("#profileNotes").value.trim(),updatedAt:serverTimestamp(),updatedBy:state.user.uid};try{await setDoc(doc(db,"schoolProfiles",schoolId),profile,{merge:true});if(state.vaultPassphrase){const secret=await encryptVaultPayload({credentials:state.schoolCredentials},state.vaultPassphrase);await setDoc(doc(db,"schoolSecrets",schoolId),{schoolId,...secret,updatedAt:serverTimestamp(),updatedBy:state.user.uid},{merge:true});}await addDoc(collection(db,"auditLogs"),{type:"school_profile_updated",schoolId,createdAt:serverTimestamp(),createdBy:state.user.uid,createdByEmail:state.user.email||""});closeSchoolProfile();showToast("Perfil da escola salvo.");}catch(error){console.error(error);showToast("Não foi possível salvar o perfil da escola.");}}


async function loadUserManagement() {
  if(!isAdmin())return;
  try {
    const [requestsSnap,usersSnap]=await Promise.all([getDocs(collection(db,"accessRequests")),getDocs(collection(db,"users"))]);
    const requests=[]; requestsSnap.forEach(s=>requests.push({uid:s.id,...s.data()}));
    const users=[]; usersSnap.forEach(s=>users.push({uid:s.id,...s.data()}));
    renderAccessRequests(requests);
    renderAuthorizedUsers(users);
  } catch(error) { console.error(error); showToast("Não foi possível carregar os usuários."); }
}

function renderAccessRequests(requests) {
  $("#requestCount").textContent=String(requests.length);
  $("#accessRequestList").innerHTML=requests.length?requests.map(req=>`<div class="access-item"><div class="access-identity"><img class="access-avatar" src="${escapeHtml(req.photoURL||"")}" alt="" onerror="this.style.visibility='hidden'"><div class="access-copy"><strong>${escapeHtml(req.displayName||"Usuário Google")}</strong><span>${escapeHtml(req.email||"")}</span><small>${escapeHtml(req.uid)}</small></div></div><div class="access-actions"><select data-role-for="${escapeHtml(req.uid)}"><option value="tecnico">Técnico</option><option value="admin">Administrador</option></select><button class="mini-button approve" type="button" data-approve-user="${escapeHtml(req.uid)}">Aprovar</button></div></div>`).join(""):`<div class="empty-preview small-empty"><strong>Nenhuma solicitação pendente</strong></div>`;
  $$('[data-approve-user]').forEach(button=>button.addEventListener('click',()=>approveUser(button.dataset.approveUser,requests.find(r=>r.uid===button.dataset.approveUser))));
  enhanceAllSelects($("#accessRequestList"));
}

function renderAuthorizedUsers(users) {
  users.sort((a,b)=>(a.displayName||a.email||"").localeCompare(b.displayName||b.email||"","pt-BR"));
  $("#authorizedUserList").innerHTML=users.length?users.map(user=>{const self=user.uid===state.user.uid;return `<div class="access-item"><div class="access-identity"><img class="access-avatar" src="${escapeHtml(user.photoURL||"")}" alt="" onerror="this.style.visibility='hidden'"><div class="access-copy"><strong>${escapeHtml(user.displayName||user.email||user.uid)}</strong><span>${escapeHtml(user.email||"")}</span><small><span class="role-badge ${user.active===false?"inactive":""}">${user.active===false?"Bloqueado":user.role||"tecnico"}</span></small></div></div><div class="access-actions"><select data-change-role="${escapeHtml(user.uid)}" ${self?"disabled":""}><option value="tecnico" ${user.role!=="admin"?"selected":""}>Técnico</option><option value="admin" ${user.role==="admin"?"selected":""}>Administrador</option></select><button class="mini-button ${user.active===false?"approve":"danger"}" type="button" data-toggle-user="${escapeHtml(user.uid)}" data-active="${user.active!==false}" ${self?"disabled":""}>${user.active===false?"Reativar":"Bloquear"}</button></div></div>`;}).join(""):`<div class="empty-preview small-empty"><strong>Nenhum usuário cadastrado</strong></div>`;
  $$('[data-change-role]').forEach(select=>select.addEventListener('change',()=>changeUserRole(select.dataset.changeRole,select.value)));
  $$('[data-toggle-user]').forEach(button=>button.addEventListener('click',()=>toggleUser(button.dataset.toggleUser,button.dataset.active==="true")));
  enhanceAllSelects($("#authorizedUserList"));
}

async function approveUser(uid,request) {
  if(!isAdmin()||!request)return;
  const role=$(`[data-role-for="${CSS.escape(uid)}"]`)?.value||"tecnico";
  try {
    await setDoc(doc(db,"users",uid),{uid,email:request.email||"",displayName:request.displayName||"",photoURL:request.photoURL||"",role,active:true,createdAt:serverTimestamp(),updatedAt:serverTimestamp(),updatedBy:state.user.uid},{merge:true});
    await deleteDoc(doc(db,"accessRequests",uid));
    await addDoc(collection(db,"auditLogs"),{type:"user_approved",targetUid:uid,role,createdAt:serverTimestamp(),createdBy:state.user.uid,createdByEmail:state.user.email||""});
    showToast("Usuário aprovado."); await loadUserManagement();
  } catch(error){console.error(error);showToast("Não foi possível aprovar o usuário.");}
}

async function changeUserRole(uid,role) {
  if(!isAdmin()||uid===state.user.uid)return;
  try { await updateDoc(doc(db,"users",uid),{role,updatedAt:serverTimestamp(),updatedBy:state.user.uid}); showToast("Perfil atualizado."); await loadUserManagement(); }
  catch(error){console.error(error);showToast("Não foi possível alterar o perfil.");}
}

async function toggleUser(uid,currentlyActive) {
  if(!isAdmin()||uid===state.user.uid)return;
  try { await updateDoc(doc(db,"users",uid),{active:!currentlyActive,updatedAt:serverTimestamp(),updatedBy:state.user.uid}); showToast(!currentlyActive?"Usuário reativado.":"Usuário bloqueado."); await loadUserManagement(); }
  catch(error){console.error(error);showToast("Não foi possível atualizar o acesso.");}
}


function schoolElement(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function resetSchoolHistory() {
  state.schoolHistoryId = null;
  state.schoolHistoryRecords = {};
  state.schoolHistoryMonth = null;
  state.schoolHistoryDay = null;
  state.schoolHistoryPanel = "calendar";
  state.schoolHistoryRequest++;
}

function schoolCardSummary(id) {
  const model = state.nativeSnapshot;
  const ledger = model?.schools?.[id];
  const report = ledger?.report;
  const run = model?.run;
  const outcome = run?.outcomes?.[id];
  if (outcome?.error) return {note:run.finishedAt ? "Consulta incompleta" : "Aguardando nova leitura"};
  if (!outcome && run?.startedAt && !run.finishedAt && run.schools?.some(school => school.id === id)) return {note:"A consultar"};
  const incomplete = report?.missing?.length || outcome?.missing?.length || ledger?.lastScan?.unknown;
  const days = new Map();
  const track = (day,released) => days.set(day,days.get(day) !== false && Boolean(released));
  if (report) {
    const A = globalThis.MonitoraAttendance;
    for (const item of report.pending) track(item.date,ledger.releases?.[A.entryKey(item)]);
  } else {
    const history = state.records[id];
    const shifts = Object.entries(history?.s || {}).filter(([,marks]) => typeof marks === "string");
    if (!shifts.some(([,marks]) => /[GRBJX]/.test(marks))) {
      return {note:incomplete ? "Leitura parcial" : "Aguardando leitura"};
    }
    for (const [shift,marks] of shifts) {
      for (let index = 0; index < marks.length; index++) {
        if ("RB".includes(marks[index])) track(index + 1,history.releases?.[index + 1]?.[shift]);
      }
    }
  }
  const released = [...days.values()].filter(Boolean).length;
  const pending = days.size - released;
  const tone = pending ? "has-pending" : incomplete ? "" : released ? "all-released" : "is-clear";
  return {tone,pending,released,note:incomplete ? "Leitura parcial" : ""};
}

function updateSchoolSyncSwitches() {
  const supported = Array.isArray(state.nativeSnapshot?.syncExcluded);
  const available = supported && Boolean(state.nativeProjection);
  const busy = state.schoolSyncSaving || ["starting","running"].includes(state.nativeScan?.status);
  const help = $("#schoolSyncHelp");
  help.hidden = available;
  help.textContent = supported ? "Faça uma consulta para carregar a lista de escolas do Monitora."
    : "Conecte o Companion 0.6.7 ou mais recente para configurar a sincronização por escola.";
  for (const toggle of $$("#schoolDirectoryCards [data-school-sync]")) toggle.disabled = !available || busy;
}

function renderSchoolDirectory() {
  const selected = state.schools[state.schoolHistoryId];
  if (state.schoolHistoryId && (!selected || selected.active === false)) resetSchoolHistory();
  $("#schoolDirectory").hidden = Boolean(state.schoolHistoryId);
  $("#schoolDetail").hidden = !state.schoolHistoryId;
  if (state.schoolHistoryId) return;
  const schools = Object.values(state.schools).filter(school => school.active !== false)
    .sort((a,b) => (a.name || a.id).localeCompare(b.name || b.id,"pt-BR"));
  const search = normalizeText($("#schoolDirectorySearch").value);
  const matching = schools.filter(school => normalizeText([school.name,school.id,school.inep,school.area,school.city].join(" ")).includes(search));
  $("#schoolDirectoryCount").textContent = (search ? matching.length + " de " : "") + schools.length
    + (schools.length === 1 ? " escola" : " escolas");
  const excluded = globalThis.MonitoraAttendance.syncExclusions(state.nativeSnapshot);
  const cards = matching.map(school => {
    const status = schoolCardSummary(school.id);
    const item = schoolElement("li",null,"school-directory-card");
    if (status.tone) item.classList.add(status.tone);
    const button = schoolElement("button",null,"school-card-open");
    button.type = "button";
    button.dataset.schoolHistory = school.id;
    const summary = schoolElement("span",null,"school-card-summary");
    if (status.pending !== undefined) {
      const pending = status.pending + (status.pending === 1 ? " dia pendente de liberação" : " dias pendentes de liberação");
      const released = status.released + (status.released === 1 ? " dia liberado para ajuste" : " dias liberados para ajuste");
      summary.append(schoolElement("span",pending,"school-card-pending-days"),
        schoolElement("span",released,status.released ? "school-card-released-days" : ""));
    }
    if (status.note) summary.append(schoolElement("span",status.note));
    const name = school.name || school.id;
    button.append(schoolElement("strong",name),summary);
    const active = !excluded.has(school.id);
    const label = schoolElement("label",null,"school-sync-control");
    const toggle = schoolElement("input");
    toggle.type = "checkbox";
    toggle.setAttribute("role","switch");
    toggle.setAttribute("aria-label","Incluir " + name + " na sincronização");
    toggle.dataset.schoolSync = school.id;
    toggle.checked = active;
    label.append(schoolElement("span",active ? "Ativa na sincronização" : "Inativa na sincronização"),toggle);
    item.append(button,label);
    return item;
  });
  $("#schoolDirectoryCards").replaceChildren(...cards);
  updateSchoolSyncSwitches();
  $("#schoolDirectoryEmpty").hidden = Boolean(cards.length);
  $("#schoolDirectoryEmpty").textContent = schools.length ? "Nenhuma escola corresponde à busca." : "Nenhuma escola carregada.";
}

async function saveSchoolSync(toggle) {
  const uid = state.user?.uid;
  if (!uid || !state.profile?.active || state.schoolSyncSaving) return;
  const schoolId = toggle.dataset.schoolSync;
  const active = toggle.checked;
  const restoreFocus = document.activeElement === toggle;
  state.schoolSyncSaving = true;
  updateSchoolSyncSwitches();
  try {
    const result = await Native.request("MFS_NATIVE_SET_SCHOOL_SYNC",{schoolId,active});
    if (state.user?.uid !== uid) return;
    applyNativeSnapshot(result.model);
    showToast(active ? "Escola incluída nas próximas consultas." : "Escola inativa nas próximas consultas.");
  } catch (error) {
    if (state.user?.uid === uid) showToast(error.message);
  } finally {
    state.schoolSyncSaving = false;
    if (state.user?.uid === uid) {
      renderSchoolDirectory();
      if (restoreFocus && document.activeElement === document.body) {
        $$("#schoolDirectoryCards [data-school-sync]").find(input => input.dataset.schoolSync === schoolId)
          ?.focus({preventScroll:true});
      }
    }
  }
}

function schoolReportContext() {
  const record = state.nativeSnapshot?.schools?.[state.schoolHistoryId];
  const report = record?.report;
  if (!report) return null;
  const A = globalThis.MonitoraAttendance;
  return {record,report,months:A.imageMonths(report,record.releases,A.calendar(record,report))};
}

function schoolDayEntries(record,day) {
  return SHIFT_ORDER.filter(shift => statusChar(record,shift,day) !== "." || record.releases?.[day]?.[shift]);
}

function chooseSchoolDay(month,record) {
  if (state.schoolHistoryDay?.startsWith(month + "-")) return state.schoolHistoryDay;
  let first = null;
  for (let day = 1; day <= daysInMonth(month); day++) {
    const entries = schoolDayEntries(record,day);
    const date = month + "-" + pad2(day);
    if (entries.some(shift => ["R","B"].includes(statusChar(record,shift,day)))) return date;
    if (entries.length && !first) first = date;
  }
  return first || month + "-01";
}

function renderSchoolDay(record,date) {
  const info = $("#schoolDayInfo");
  if (!info) return;
  const day = Number(date.slice(-2));
  const legacy = !isNativeMonth(record.month || date.slice(0,7));
  const entries = legacy ? effectiveShiftsForSchool(state.schoolHistoryId,record) : schoolDayEntries(record,day);
  info.replaceChildren(schoolElement("h4",formatDateBR(date)));
  if (!entries.length) {
    info.append(schoolElement("p","Sem registro para este dia.","muted"));
    return;
  }
  const list = schoolElement("ul");
  for (const shift of entries) {
    const status = STATUS_INFO[statusChar(record,shift,day)] || STATUS_INFO["?"];
    const release = record.releases?.[day]?.[shift];
    const reason = record.r?.[day]?.[shift] || "";
    const item = schoolElement("li");
    item.append(schoolElement("strong",SHIFT_LABELS[shift]),
      document.createTextNode(" · " + status.label + (release ? " · Liberado para ajuste" : "") + (reason ? " · " + reason : "")));
    if (legacy) reportButton(item,"Editar",() => openStatusEditor(state.schoolHistoryId,day,shift,date.slice(0,7)));
    list.append(item);
  }
  info.append(list);
}

function renderSchoolMonth(record,month) {
  const grid = globalThis.MonitoraAttendance.monthGrid(month);
  const schoolId = state.schoolHistoryId;
  const activeDate = chooseSchoolDay(month,record);
  state.schoolHistoryDay = activeDate;
  const table = schoolElement("table",null,"school-month-grid");
  table.setAttribute("aria-label","Calendário de " + monthLabel(month));
  const heading = table.createTHead().insertRow();
  for (const weekDay of ["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"]) {
    const th = schoolElement("th",weekDay);
    th.scope = "col";
    heading.append(th);
  }
  const body = table.createTBody();
  let row;
  for (const [index,date] of grid.entries()) {
    if (index % 7 === 0) row = body.insertRow();
    const cell = row.insertCell();
    if (!date) { cell.className = "is-outside"; continue; }
    const day = Number(date.slice(-2));
    const turns = schoolDayEntries(record,day);
    if (!turns.length) cell.classList.add("is-unread");
    const button = schoolElement("button",String(day),"school-day-button");
    button.type = "button";
    button.dataset.schoolDay = date;
    button.setAttribute("aria-label",formatDateBR(date) + " · ver turnos");
    button.setAttribute("aria-pressed",String(date === activeDate));
    cell.classList.toggle("is-selected",date === activeDate);
    cell.append(button);
    const shifts = schoolElement("div",null,"school-month-shifts");
    for (const shift of turns) {
      const char = statusChar(record,shift,day);
      const status = STATUS_INFO[char] || STATUS_INFO["?"];
      const release = record.releases?.[day]?.[shift];
      const description = SHIFT_LABELS[shift] + " · " + status.label + (release ? " · Liberado para ajuste" : "");
      const chip = schoolElement("button",shiftCode(shift),"status-chip " + status.cls + (release ? " released" : ""));
      chip.type = "button";
      chip.title = description;
      chip.setAttribute("aria-label",formatDateBR(date) + " · " + description);
      Object.assign(chip.dataset,{editStatus:"1",schoolId,day:String(day),shift,statusChar:char,month,
        selectionKey:selectionKey(schoolId,day,shift,month)});
      shifts.append(chip);
    }
    cell.append(shifts);
  }
  const wrap = schoolElement("div",null,"school-month-wrap");
  wrap.append(table);
  const legend = schoolElement("ul",null,"school-calendar-legend");
  for (const [style,label] of [["","Frequência pendente"],["is-technician","Justificada pelo técnico"],
    ["is-justified","Justificada pela escola"],["is-recorded","Frequência registrada"],["is-no-lesson","Dia não letivo"],
    ["is-released","Liberado para ajuste"]]) {
    const item = schoolElement("li",null,style);
    item.append(schoolElement("i"),document.createTextNode(label));
    legend.append(item);
  }
  const info = schoolElement("div",null,"card school-day-info");
  info.id = "schoolDayInfo";
  info.setAttribute("aria-live","polite");
  $("#schoolHistoryMonths").replaceChildren(wrap,legend,info);
  renderSchoolDay(record,activeDate);
  restoreBulkSelectionInCalendar(wrap);
}

function renderSchoolReportPanel(context) {
  const panel = schoolElement("div",null,"card school-panel-content");
  const view = state.schoolHistoryPanel;
  if (!context) {
    panel.append(schoolElement("p","Faça uma consulta ao Monitora para gerar o relatório.","muted"));
  } else {
    const {record,report} = context;
    const A = globalThis.MonitoraAttendance;
    panel.append(schoolElement("h3",view === "report" ? "Relatório diário" : view === "pending" ? "Pendências" : "Liberações"));
    if (view !== "releases") panel.append(schoolElement("p",formatDateBR(report.from) + " a " + formatDateBR(report.to),"muted"));
    if (view === "report") {
      panel.append(schoolElement("p",report.pending.length + " turno(s) para ajuste na última leitura."));
      if (report.missing?.length) panel.append(schoolElement("p","Meses sem leitura: " + report.missing.map(monthLabel).join(", ") + ".","muted"));
      const button = reportButton(panel,"Relatório e ajustes",openNativeReport);
      button.id = "schoolHistoryReport";
    }
    if (view === "pending") {
      const list = schoolElement("ul");
      for (const item of report.pending) {
        const released = record.releases?.[A.entryKey(item)];
        list.append(schoolElement("li",formatDateBR(item.date) + " · " + globalThis.MonitoraCore.turns[item.turn]
          + " · " + A.statuses[item.status] + (released ? " · Liberado para ajuste" : "")));
      }
      if (list.children.length) panel.append(list);
      else panel.append(schoolElement("p","Nenhum turno para ajuste na última leitura.","muted"));
    }
    if (view === "releases") {
      const list = schoolElement("ul");
      for (const [key,appliedAt] of Object.entries(record.releases || {}).sort(([a],[b]) => b.localeCompare(a))) {
        const [date,turn] = key.split("|");
        const stamp = new Date(appliedAt);
        if (!globalThis.MonitoraCore.turns[turn] || Number.isNaN(stamp.getTime())) continue;
        list.append(schoolElement("li",formatDateBR(date) + " · " + globalThis.MonitoraCore.turns[turn]
          + " · Registrado em " + stamp.toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"})));
      }
      if (list.children.length) panel.append(list);
      else panel.append(schoolElement("p","Nenhuma liberação registrada.","muted"));
      const pending = report.pending.filter(item => !record.releases?.[A.entryKey(item)]);
      if (pending.length) reportButton(panel,"Registrar liberação",() => nativeReportRelease(record,pending,closeNativeReport));
    }
  }
  $("#schoolHistoryMonths").replaceChildren(panel);
}

function renderSchoolHistory() {
  renderSchoolDirectory();
  const schoolId = state.schoolHistoryId;
  const school = state.schools[schoolId];
  if (!school) return;
  const title = schoolElement("h2",school.name || schoolId);
  title.id = "schoolDetailTitle";
  title.tabIndex = -1;
  const readTime = new Date(state.nativeSnapshot?.schools?.[schoolId]?.lastScan?.time);
  const source = Number.isNaN(readTime.getTime()) ? "Histórico de frequência"
    : "Última leitura em " + readTime.toLocaleString("pt-BR",{dateStyle:"short",timeStyle:"short"}) + ".";
  $("#schoolHistoryHeader").replaceChildren(title,schoolElement("p",source,"muted"));
  const context = schoolReportContext();
  $("#schoolHistoryCharge").disabled = !context?.report.pending.length;
  $("#schoolHistoryImage").disabled = !context?.months.length;
  $("#schoolHistorySql").disabled = !context?.report.pending.length || context.report.pending.some(item => !item.date.startsWith("2026-"));
  for (const tab of $$("[data-school-panel]")) tab.setAttribute("aria-pressed",String(tab.dataset.schoolPanel === state.schoolHistoryPanel));
  const months = Object.keys(state.schoolHistoryRecords).sort();
  const calendar = state.schoolHistoryPanel === "calendar";
  $("#schoolMonthBar").hidden = !calendar || !months.length;
  if (!calendar) {
    renderSchoolReportPanel(context);
    return;
  }
  if (!months.length) {
    $("#schoolHistoryMonths").replaceChildren(schoolElement("p","Nenhum calendário encontrado para esta escola.","muted"));
    return;
  }
  const month = months.includes(state.schoolHistoryMonth) ? state.schoolHistoryMonth : months.at(-1);
  state.schoolHistoryMonth = month;
  $("#schoolMonthHeading").textContent = monthLabel(month);
  $("#schoolHistoryMonth").replaceChildren(...months.map(value => new Option(monthLabel(value),value)));
  $("#schoolHistoryMonth").value = month;
  $("#schoolMonthPrevious").disabled = month === months[0];
  $("#schoolMonthNext").disabled = month === months.at(-1);
  renderSchoolMonth(state.schoolHistoryRecords[month],month);
}

function moveSchoolMonth(offset) {
  const months = Object.keys(state.schoolHistoryRecords).sort();
  const next = months[months.indexOf(state.schoolHistoryMonth) + offset];
  if (!next) return;
  changeSchoolMonth(next);
}

function changeSchoolMonth(month) {
  if (!Object.hasOwn(state.schoolHistoryRecords,month)) return;
  state.schoolHistoryMonth = month;
  state.schoolHistoryDay = null;
  renderSchoolHistory();
}


async function loadSchoolHistory(schoolId = state.schoolHistoryId) {
  if (!schoolId || !db || !state.profile) { renderSchoolHistory(); return; }
  state.schoolHistoryId = schoolId;
  renderSchoolDirectory();
  const requestId = ++state.schoolHistoryRequest;
  const container = $("#schoolHistoryMonths");
  if (container && !Object.keys(state.schoolHistoryRecords).length) container.innerHTML = '<article class="card history-loading-card"><span class="history-loader"></span><strong>Carregando histórico...</strong></article>';
  const months = availableMonths().sort();
  try {
    const pairs = await Promise.all(months.map(async month => {
      if (isNativeMonth(month)) {
        const record = state.nativeProjection.recordsByMonth[month]?.[schoolId];
        return record ? [month,record] : null;
      }
      const catalogId = state.schools[schoolId]?.catalogId || schoolId;
      if (state.nativeProjection && !state.schoolCatalog[catalogId]) return null;
      const snap = await getDoc(doc(db,"months",month,"schools",catalogId));
      return snap.exists() ? [month, snap.data()] : null;
    }));
    if (requestId !== state.schoolHistoryRequest) return;
    state.schoolHistoryRecords = Object.fromEntries(pairs.filter(Boolean));
    renderSchoolHistory();
  } catch (error) {
    console.error("Falha ao carregar histórico da escola:", error);
    if (requestId !== state.schoolHistoryRequest) return;
    if (container) container.innerHTML = '<article class="card history-empty-card"><strong>Não foi possível carregar</strong><span>Confira sua conexão e tente novamente.</span></article>';
  }
}

function openSchoolHistory(schoolId) {
  if (!state.schools[schoolId] || state.schools[schoolId].active === false) return;
  resetSchoolHistory();
  state.schoolHistoryId = schoolId;
  renderSchoolDirectory();
  renderSchoolHistory();
  switchView("school");
  $("#schoolDetailTitle")?.focus();
}

function switchView(view) {
  if (view === "users" && !isAdmin()) return;

  if ($(".view.active")?.dataset.viewPanel !== view && state.bulkSelection?.size) clearBulkSelection();
  closeCustomSelects();

  const current = $(".view.active");
  const next = $(`.view[data-view-panel="${view}"]`);

  if (current === next) {
    setMonitorPerformanceMode(view === "monitor");
    if (view === "users") loadUserManagement();
    if (view === "assistant") refreshAssistantStatus();
    if (view === "school") { renderSchoolDirectory(); if (state.schoolHistoryId) loadSchoolHistory(state.schoolHistoryId); }
    $("#sidebar").classList.remove("open");
    return;
  }

  $$(".nav-button").forEach(btn => btn.classList.toggle("active", btn.dataset.view === view));
  $$(".view").forEach(panel => panel.classList.toggle("active", panel === next));

  const labels = { monitor:"Acompanhamento", ops:"Operação & logs", school:"Escolas", assistant:"Assistente", users:"Usuários" };
  setMonitorPerformanceMode(view === "monitor");
  $("#workspaceTitle").textContent = labels[view] || "MFS";
  $("#sidebar").classList.remove("open");

  if (next) {
    next.classList.remove("soft-view-enter");
    requestAnimationFrame(() => next.classList.add("soft-view-enter"));
  }

  if (view === "users") loadUserManagement();
  if (view === "assistant") refreshAssistantStatus();
  if (view === "ops") renderOpsCenter();
  if (view === "school") { renderSchoolDirectory(); if (state.schoolHistoryId) loadSchoolHistory(state.schoolHistoryId); }
}


function companionStatusLabel(char){return STATUS_INFO[char]?.label||"Desconhecido";}
function syncRunMillis(run){const value=run?.createdAt||run?.updatedAt;if(value?.toMillis)return value.toMillis();if(value?.seconds)return value.seconds*1000;if(typeof value==="string"){const t=Date.parse(value);return Number.isFinite(t)?t:0;}return 0;}
function latestSyncRun(){return (state.syncRuns||[]).slice().sort((a,b)=>syncRunMillis(b)-syncRunMillis(a))[0]||null;}
function changeLogMessage(change){const school=change.schoolName||change.schoolId,shift=SHIFT_LABELS[change.shift]||change.shift,date=formatDateBR(change.date);if(change.after==="G"&&change.before==="R")return `${school} realizou a presença do turno ${shift} - ${date}`;if(change.after==="G")return `${school} registrou a presença do turno ${shift} - ${date}`;if(change.after==="R")return `${school} está pendente no turno ${shift} - ${date}`;if(change.after==="J")return `${school} teve o turno ${shift} justificado - ${date}`;if(change.after==="X")return `${school} foi marcado como não letivo no turno ${shift} - ${date}`;if(change.after===".")return `${school} teve o registro do turno ${shift} removido - ${date}`;return `${school}: ${companionStatusLabel(change.before)} → ${companionStatusLabel(change.after)} · ${shift} · ${date}`;}

function isNativeMonth(month) {
  return Object.hasOwn(state.nativeProjection?.months || {},month);
}

function visibleHistoricalRecords(records) {
  if (!state.nativeProjection) return records;
  return Object.fromEntries(Object.entries(state.schools).flatMap(([id,meta]) => {
    const record = records[meta.catalogId || id];
    return record ? [[id,record]] : [];
  }));
}

function setVisibleMonthRecords() {
  state.records = isNativeMonth(state.month) ? state.nativeProjection.recordsByMonth[state.month] || {}
    : visibleHistoricalRecords(state.historicalRecords);
}

function refreshNativeProjection() {
  state.nativeProjection = globalThis.MfsAttendanceModel.project(state.nativeSnapshot,state.schoolCatalog);
  state.schools = state.nativeProjection?.schools || state.schoolCatalog;
  state.syncRuns = state.nativeProjection?.syncRuns || [];
  setVisibleMonthRecords();
}

function applyNativeSnapshot(model) {
  const fingerprint = JSON.stringify(model);
  if (fingerprint === state.nativeFingerprint) return;
  state.nativeFingerprint = fingerprint;
  state.nativeSnapshot = model;
  refreshNativeProjection();
  clearBulkSelection();
  renderMonthSelect();
  renderSchoolDirectory();
  if (isNativeMonth(state.month) && state.unsubMonthRecords) {
    state.unsubMonthRecords();
    state.unsubMonthRecords = null;
  }
  scheduleMonitorRender();
  if ($("#view-ops")?.classList.contains("active")) renderOpsCenter();
  if ($("#view-school")?.classList.contains("active")) loadSchoolHistory(state.schoolHistoryId);
  if ($("#view-assistant")?.classList.contains("active")) refreshAssistantStatus();
}

function showNativeScan(scan) {
  state.nativeScan = scan;
  const busy = scan && ["starting","running"].includes(scan.status);
  $("#startNativeSync").disabled = Boolean(busy);
  $("#stopNativeSync").hidden = !busy;
  $("#syncResult").textContent = scan?.message || "Companion conectado. Escolha o período da consulta.";
  updateSchoolSyncSwitches();
}

async function refreshNativeConnection() {
  const uid = state.user?.uid;
  if (!uid || !state.profile?.active) return;
  const result = await Native.request("MFS_NATIVE_SNAPSHOT");
  if (state.user?.uid !== uid || !state.profile?.active) return;
  applyNativeSnapshot(result.model);
  showNativeScan(result.scan);
  clearTimeout(state.nativePollTimer);
  if (result.scan && ["starting","running"].includes(result.scan.status)) {
    state.nativePollTimer = setTimeout(() => refreshNativeConnection().catch(error => {
      showNativeScan(null);
      $("#syncResult").textContent = error.message;
    }),1600);
  }
}

function openSyncModal() {
  if (!state.profile?.active) return;
  const today = localISODate();
  const modal = $("#syncMonitoraModal");
  $("#syncCompanionId").value = Native.id();
  $("#syncFrom").value ||= today.slice(0,7) + "-01";
  $("#syncTo").value ||= today;
  modal.classList.add("open");
  modal.setAttribute("aria-hidden","false");
  if (Native.id()) refreshNativeConnection().catch(error => { $("#syncResult").textContent = error.message; });
}

function closeSyncModal() {
  $("#syncMonitoraModal").classList.remove("open");
  $("#syncMonitoraModal").setAttribute("aria-hidden","true");
}

async function startNativeSync() {
  const uid = state.user?.uid;
  if (!uid || !state.profile?.active) return;
  $("#startNativeSync").disabled = true;
  try {
    Native.save($("#syncCompanionId").value);
    const {from,to} = globalThis.MonitoraAttendance.period($("#syncFrom").value,$("#syncTo").value);
    const result = await Native.request("MFS_NATIVE_SCAN",{from,to});
    if (state.user?.uid !== uid || !state.profile?.active) return;
    showNativeScan(result.scan);
    await refreshNativeConnection();
  } catch (error) {
    $("#startNativeSync").disabled = false;
    $("#syncResult").textContent = error.message;
  }
}

async function cancelNativeSync() {
  if (!state.profile?.active || !state.nativeScan?.id) return;
  try {
    await Native.request("MFS_NATIVE_CANCEL",{scanId:state.nativeScan.id});
    await refreshNativeConnection();
  } catch (error) {
    $("#syncResult").textContent = error.message;
  }
}

function closeNativeReport() {
  const modal = $("#nativeReportModal");
  modal.classList.remove("open");
  modal.setAttribute("aria-hidden","true");
  $("#nativeReportBody").replaceChildren();
  $("#nativeReportActions").replaceChildren();
}

function nativeReportView(title, schoolName) {
  $("#nativeReportTitle").textContent = title;
  $("#nativeReportSchool").textContent = schoolName;
  const body = $("#nativeReportBody");
  const actions = $("#nativeReportActions");
  body.replaceChildren();
  actions.replaceChildren();
  const modal = $("#nativeReportModal");
  modal.classList.add("open");
  modal.setAttribute("aria-hidden","false");
  return {body,actions};
}

function reportButton(container,label,action,primary = false) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = primary ? "button primary" : "button ghost";
  button.textContent = label;
  button.onclick = action;
  container.append(button);
  return button;
}

function reportParagraph(container,text) {
  const element = document.createElement("p");
  element.className = "muted";
  element.textContent = text;
  container.append(element);
}

function nativeReportText(title,school,text,back) {
  const {body,actions} = nativeReportView(title,school);
  const field = document.createElement("textarea");
  field.readOnly = true;
  field.rows = 8;
  field.className = "native-report-text";
  field.setAttribute("aria-label",title);
  field.value = text;
  body.append(field);
  reportButton(actions,"Voltar",back);
  reportButton(actions,"Copiar",() => copyText(text),true);
}

function nativeReportImage(record,months,back) {
  const {body,actions} = nativeReportView("Imagem para WhatsApp",record.name);
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role","img");
  const select = document.createElement("select");
  const pending = globalThis.MonitoraAttendance.imageMonthsWithPending(months,record.report);
  const scope = schoolElement("label","Meses para exportar","school-png-scope");
  const pendingOption = new Option("Somente meses com pendências","meses-com-pendencias");
  pendingOption.disabled = !pending.length;
  select.append(new Option("Todos os meses",""),pendingOption);
  for (const month of months) select.append(new Option(monthLabel(month.month),month.month));
  scope.append(select);
  body.append(scope);
  if (!pending.length) body.append(schoolElement("p","Nenhum mês tem pendências no relatório selecionado.","muted"));
  let index = 0;
  let current;
  const pages = schoolElement("div","","school-png-pages");
  const previous = reportButton(pages,"Anterior",() => { index -= 1; update(); });
  const pageInfo = schoolElement("span","","muted");
  pageInfo.setAttribute("aria-live","polite");
  pages.append(pageInfo);
  const next = reportButton(pages,"Próximo",() => { index += 1; update(); });
  const preview = schoolElement("div","","school-png-preview");
  preview.append(canvas);
  body.append(pages,preview);
  reportButton(actions,"Voltar",back);
  const download = reportButton(actions,"Baixar PNG",() => {
    const filename = "frequencia-" + record.id + "-" + current.month + ".png";
    canvas.toBlob(blob => {
      if (!blob) return showToast("Não foi possível gerar a imagem.");
      downloadNativeFile(blob,filename);
    });
  },true);
  function update() {
    const chosen = select.value === "meses-com-pendencias" ? pending : select.value ? months.filter(month => month.month === select.value) : months;
    current = chosen[index];
    pages.hidden = chosen.length < 2;
    pageInfo.textContent = "Mês " + (index + 1) + " de " + chosen.length + " · Um PNG por mês";
    previous.disabled = index === 0;
    next.disabled = index >= chosen.length - 1;
    preview.hidden = !current;
    download.disabled = !current;
    if (!current) return;
    canvas.setAttribute("aria-label","Calendário para WhatsApp de " + monthLabel(current.month));
    globalThis.MonitoraCalendarImage.render(canvas,record,current);
    preview.scrollTop = 0;
  }
  select.onchange = () => { index = 0; update(); };
  update();
}

function downloadNativeFile(blob,filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}

function nativeReportLines(record) {
  const A = globalThis.MonitoraAttendance;
  const report = record.report;
  const dates = "Período consultado: " + formatDateBR(report.from) + " a " + formatDateBR(report.to);
  const rows = report.pending.map(row => formatDateBR(row.date) + " · " + globalThis.MonitoraCore.turns[row.turn]
    + " · " + A.statuses[row.status] + (record.releases?.[A.entryKey(row)] ? " · Liberado para ajuste" : ""));
  if (!rows.length) rows.push("Sem pendências entre os registros consultados.");
  if (report.missing?.length) rows.push("Meses sem leitura: " + report.missing.map(monthLabel).join(", ") + ".");
  return [record.name,dates,...rows].join("\n");
}

function exportNativeReports() {
  if (!state.profile?.active) return;
  const reports = Object.keys(state.schools).map(id => state.nativeSnapshot?.schools?.[id]).filter(record => record?.report);
  if (!reports.length) return showToast("Consulte o Monitora para gerar os relatórios.");
  downloadNativeFile(new Blob(["\ufeff",reports.map(nativeReportLines).join("\n\n")],{type:"text/plain;charset=utf-8"}),
    "relatorios-mfs-" + localISODate() + ".txt");
}

function nativeReportRelease(record,rows,back) {
  const {body,actions} = nativeReportView("Registrar liberação aplicada",record.name);
  reportParagraph(body,"Marque os turnos cujo ajuste já foi liberado.");
  const bulk = schoolElement("label",null,"native-release-row");
  const selectAll = document.createElement("input");
  selectAll.type = "checkbox";
  bulk.append(selectAll,schoolElement("strong","Selecionar todos os dias e turnos"));
  body.append(bulk);
  const choices = rows.map(row => {
    const label = document.createElement("label");
    label.className = "native-release-row";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    label.append(checkbox,formatDateBR(row.date) + " · " + globalThis.MonitoraCore.turns[row.turn]);
    body.append(label);
    return {row,checkbox};
  });
  selectAll.onchange = () => {
    for (const {checkbox} of choices) checkbox.checked = selectAll.checked;
  };
  for (const {checkbox} of choices) {
    checkbox.onchange = () => {
      const selected = choices.filter(item => item.checkbox.checked).length;
      selectAll.checked = selected === choices.length;
      selectAll.indeterminate = selected > 0 && !selectAll.checked;
    };
  }
  reportButton(actions,"Voltar",back);
  const apply = reportButton(actions,"Confirmar registro local",async () => {
    const selected = choices.filter(item => item.checkbox.checked).map(({row}) => ({date:row.date,turn:row.turn}));
    if (!selected.length) return showToast("Selecione as datas e os turnos liberados.");
    const uid = state.user?.uid;
    if (!uid || !state.profile?.active) return;
    apply.disabled = true;
    try {
      const result = await Native.request("MFS_NATIVE_RELEASE",{schoolId:record.id,rows:selected});
      if (state.user?.uid !== uid || !state.profile?.active) return;
      applyNativeSnapshot(result.model);
      showToast("Liberação registrada.");
      back();
    } catch (error) { showToast(error.message); }
    finally { apply.disabled = false; }
  },true);
}

function openNativeReport() {
  const schoolId = state.schoolHistoryId;
  const record = state.nativeSnapshot?.schools?.[schoolId];
  const report = record?.report;
  if (!report || !state.schools[schoolId] || !state.profile?.active) return;
  const A = globalThis.MonitoraAttendance;
  const {body,actions} = nativeReportView("Relatório e ajustes",record.name);
  const reopen = () => openNativeReport();
  reportParagraph(body,formatDateBR(report.from) + " a " + formatDateBR(report.to));
  reportParagraph(body,report.pending.length + " turno(s) para ajuste na última leitura.");
  if (report.missing?.length) reportParagraph(body,"Meses sem leitura: " + report.missing.map(monthLabel).join(", ") + ".");
  const releases = record.releases || {};
  if (report.pending.length) {
    const list = document.createElement("ul");
    list.className = "native-report-list";
    for (const row of report.pending) {
      const item = document.createElement("li");
      const released = releases[A.entryKey(row)];
      item.textContent = formatDateBR(row.date) + " · " + globalThis.MonitoraCore.turns[row.turn] + " · "
        + A.statuses[row.status] + (released ? " · Liberado para ajuste" : "");
      list.append(item);
    }
    body.append(list);
    reportButton(actions,"Cobrança WhatsApp",() => nativeReportText("Cobrança para WhatsApp",record.name,A.reportCharge(record,report),reopen));
    if (report.pending.every(row=>row.date.startsWith("2026-"))) {
      reportButton(actions,"SQL de ajuste",() => nativeReportText("SQL de ajuste",record.name,A.reportSQL(report),reopen));
    }
    const pendingRelease = report.pending.filter(row=>!releases[A.entryKey(row)]);
    if (pendingRelease.length) reportButton(actions,"Registrar liberação",() => nativeReportRelease(record,pendingRelease,reopen));
  }
  const months = A.imageMonths(report,releases,A.calendar(record,report));
  if (months.length) reportButton(actions,"Imagem do calendário",() => nativeReportImage(record,months,reopen));
  reportButton(actions,"Copiar relatório",() => copyText(nativeReportLines(record)));
  reportButton(actions,"Justificativas",() => Native.request("MFS_NATIVE_JUSTIFICATIONS",{schoolId}).catch(error => showToast(error.message)));
}

function bindSchoolExplorer() {
  $("#schoolDirectorySearch").addEventListener("input",renderSchoolDirectory);
  $("#schoolDirectoryCards").addEventListener("click",event => {
    const card = event.target.closest("[data-school-history]");
    if (card) openSchoolHistory(card.dataset.schoolHistory);
  });
  $("#schoolDirectoryCards").addEventListener("change",event => {
    if (event.target.matches("[data-school-sync]")) void saveSchoolSync(event.target);
  });
  $("#returnToSchoolDirectory").addEventListener("click",() => {
    clearBulkSelection();
    resetSchoolHistory();
    renderSchoolDirectory();
    $("#schoolDirectorySearch").focus();
  });
  for (const tab of $$("[data-school-panel]")) tab.addEventListener("click",() => {
    clearBulkSelection();
    state.schoolHistoryPanel = tab.dataset.schoolPanel;
    renderSchoolHistory();
  });
  $("#schoolHistoryMonth").addEventListener("change",event => changeSchoolMonth(event.target.value));
  $("#schoolMonthPrevious").addEventListener("click",() => moveSchoolMonth(-1));
  $("#schoolMonthNext").addEventListener("click",() => moveSchoolMonth(1));
  $("#schoolHistoryCharge").addEventListener("click",() => {
    const context = schoolReportContext();
    if (context?.report.pending.length) nativeReportText("Cobrança para WhatsApp",context.record.name,
      globalThis.MonitoraAttendance.reportCharge(context.record,context.report),closeNativeReport);
  });
  $("#schoolHistorySql").addEventListener("click",() => {
    const context = schoolReportContext();
    if (context?.report.pending.length) nativeReportText("SQL de ajuste",context.record.name,
      globalThis.MonitoraAttendance.reportSQL(context.report),closeNativeReport);
  });
  $("#schoolHistoryImage").addEventListener("click",() => {
    const context = schoolReportContext();
    if (context?.months.length) nativeReportImage(context.record,context.months,closeNativeReport);
  });
  $("#schoolHistoryMonths").addEventListener("click",event => {
    const day = event.target.closest("[data-school-day]");
    if (day) {
      const current = $("#schoolHistoryMonths [aria-pressed='true'][data-school-day]");
      current?.setAttribute("aria-pressed","false");
      current?.closest("td")?.classList.remove("is-selected");
      day.setAttribute("aria-pressed","true");
      day.closest("td").classList.add("is-selected");
      state.schoolHistoryDay = day.dataset.schoolDay;
      renderSchoolDay(state.schoolHistoryRecords[state.schoolHistoryMonth],state.schoolHistoryDay);
      return;
    }
    const shift = event.target.closest("[data-edit-status]");
    if (shift && Date.now() >= state.suppressStatusClickUntil) {
      openStatusEditor(shift.dataset.schoolId,shift.dataset.day,shift.dataset.shift,shift.dataset.month);
    }
  });
}

function bindEvents() {
  $("#syncMonitoraButton")?.addEventListener("click",openSyncModal);
  $("#closeSyncModal")?.addEventListener("click",closeSyncModal);
  $("#cancelSync")?.addEventListener("click",closeSyncModal);
  $("#googleLoginButton")?.addEventListener("click",async()=>{
    try { const provider=new GoogleAuthProvider(); provider.setCustomParameters({prompt:"select_account"}); await signInWithPopup(auth,provider); }
    catch(error){console.error(error);showToast("Não foi possível entrar com Google.");}
  });
  $("#pendingLogoutButton")?.addEventListener("click",()=>firebaseSignOut(auth));
  $("#userMenuButton")?.addEventListener("click",()=>{ if(confirm("Deseja sair do MFS?")) firebaseSignOut(auth); });
  $("#menuToggle")?.addEventListener("click",()=>$("#sidebar").classList.toggle("open"));
  $$(".nav-button").forEach(button=>button.addEventListener("click",()=>{
    if (button.dataset.view === "school") resetSchoolHistory();
    switchView(button.dataset.view);
  }));
  $$('[data-go-view]').forEach(button=>button.addEventListener('click',()=>switchView(button.dataset.goView)));
  $("#monthSelect")?.addEventListener("change",event=>{state.month=event.target.value;subscribeMonthRecords(state.month);});
  bindSchoolExplorer();
  $("#refreshSchoolHistory")?.addEventListener("click",()=>loadSchoolHistory(state.schoolHistoryId));
  $("#schoolHistoryProfile")?.addEventListener("click",()=>{ if(state.schoolHistoryId) openSchoolProfile(state.schoolHistoryId); });
  $("#closeNativeReport")?.addEventListener("click",closeNativeReport);
  $("#nativeReportModal")?.addEventListener("click",event=>{ if(event.target.id === "nativeReportModal") closeNativeReport(); });
  $("#schoolHistoryMonths")?.addEventListener("pointerdown",event=>{const button=event.target.closest('.status-chip[data-status-char="R"]');if(button)beginPendingDrag(event,button);});
  $("#schoolHistoryMonths")?.addEventListener("pointerover",event=>{const button=event.target.closest('.status-chip[data-status-char="R"]');if(button)movePendingDrag(button);});
  $("#schoolSearch")?.addEventListener("input",event=>{
    state.search=event.target.value;
    clearTimeout(monitorSearchTimer);
    monitorSearchTimer=setTimeout(()=>renderMonitor(),110);
  });
  $("#shiftFilter")?.addEventListener("change",event=>{state.shift=event.target.value;renderMonitor();});
  $("#statusFilter")?.addEventListener("change",event=>{state.status=event.target.value;renderMonitor();});
  $("#schoolList")?.addEventListener("click",event=>{
    const historyButton=event.target.closest("[data-school-history]");
    if(historyButton){openSchoolHistory(historyButton.dataset.schoolHistory);return;}
    const profileButton=event.target.closest("[data-school-profile]");
    if(profileButton){openSchoolProfile(profileButton.dataset.schoolProfile);return;}
    const button=event.target.closest("[data-edit-status]");
    if(button){if(Date.now()<state.suppressStatusClickUntil)return;openStatusEditor(button.dataset.schoolId,button.dataset.day,button.dataset.shift,button.dataset.month||state.month);}
  });
  $("#schoolList")?.addEventListener("pointerdown",event=>{const button=event.target.closest('.status-chip[data-status-char="R"]');if(button)beginPendingDrag(event,button);});
  $("#schoolList")?.addEventListener("pointerover",event=>{const button=event.target.closest('.status-chip[data-status-char="R"]');if(button)movePendingDrag(button);});
  document.addEventListener("pointerup",finishPendingDrag);
  $("#closeEditor")?.addEventListener("click",closeStatusEditor);
  $("#cancelEditor")?.addEventListener("click",closeStatusEditor);
  $("#statusModal")?.addEventListener("click",event=>{if(event.target.id==="statusModal")closeStatusEditor();});
  $("#editorStatus")?.addEventListener("change",updateEditorHint);
  $("#saveEditor")?.addEventListener("click",saveStatusEditor);

  $("#opsDate")?.addEventListener("change",event=>{state.opsDate=event.target.value;renderOpsCenter();});
  $("#opsShift")?.addEventListener("change",event=>{state.opsShift=event.target.value;renderOpsCenter();});
  $("#refreshOps")?.addEventListener("click",async () => {
    if (Native.id()) await refreshNativeConnection().catch(error => showToast(error.message));
    renderOpsCenter();
  });
  $("#opsSyncButton")?.addEventListener("click",openSyncModal);
  $("#exportNativeReports")?.addEventListener("click",exportNativeReports);
  $("#copyAllOpsCharges")?.addEventListener("click",copyAllOpsCharges);
  $("#startNativeSync")?.addEventListener("click",startNativeSync);
  $("#stopNativeSync")?.addEventListener("click",cancelNativeSync);
  $$('[data-ops-charge-view]').forEach(button=>button.addEventListener("click",()=>{state.opsChargeView=button.dataset.opsChargeView;sessionStorage.setItem("mfs-ops-charge-view",state.opsChargeView);renderOpsCenter();}));
  $("#view-ops")?.addEventListener("click",event=>{const charge=event.target.closest("[data-ops-charge-index]");if(charge){const group=state.opsChargeGroups[Number(charge.dataset.opsChargeIndex)];if(group)copyText(chargeMessage(group,$("#opsDate").value));return;}const schoolCharge=event.target.closest("[data-ops-charge-school]");if(schoolCharge){const group=state.opsChargeGroups.find(g=>g.id===schoolCharge.dataset.opsChargeSchool);if(group)copyText(chargeMessage(group,$("#opsDate").value));return;}const profile=event.target.closest("[data-school-profile]");if(profile)openSchoolProfile(profile.dataset.schoolProfile);});

  $("#assistantTopButton")?.addEventListener("click",()=>switchView("assistant"));
  $("#refreshAssistantButton")?.addEventListener("click",refreshAssistantStatus);
  $("#notificationButton")?.addEventListener("click",requestBrowserNotifications);
  $("#waterDoneButton")?.addEventListener("click",registerWater);
  $("#waterIntervalSelect")?.addEventListener("change",event=>saveAssistantSetting({waterIntervalMinutes:Number(event.target.value)}));
  $("#addTaskButton")?.addEventListener("click",addTask);
  $("#taskTitleInput")?.addEventListener("keydown",event=>{if(event.key==="Enter")addTask();});
  $("#taskList")?.addEventListener("click",event=>{const toggle=event.target.closest("[data-task-toggle]");if(toggle){toggleTask(toggle.dataset.taskToggle);return;}const del=event.target.closest("[data-task-delete]");if(del)deleteTaskById(del.dataset.taskDelete);});
  $("#addEventButton")?.addEventListener("click",addAssistantEvent);
  $("#bulkChargeButton")?.addEventListener("click",copyBulkCharges);
  $("#bulkApplyButton")?.addEventListener("click",applyBulkStatus);
  $("#bulkClearButton")?.addEventListener("click",clearBulkSelection);
  $("#closeSchoolProfile")?.addEventListener("click",closeSchoolProfile);
  $("#cancelSchoolProfile")?.addEventListener("click",closeSchoolProfile);
  $("#saveSchoolProfile")?.addEventListener("click",saveSchoolProfile);
  $("#schoolProfileModal")?.addEventListener("click",event=>{if(event.target.id==="schoolProfileModal")closeSchoolProfile();});
  $$(".profile-tab").forEach(button=>button.addEventListener("click",()=>{$$(".profile-tab").forEach(x=>x.classList.toggle("active",x===button));$$(".profile-tab-panel").forEach(panel=>panel.classList.toggle("active",panel.dataset.profilePanel===button.dataset.profileTab));}));
  $("#unlockVaultButton")?.addEventListener("click",ensureVaultForProfile);
  $("#addCredentialButton")?.addEventListener("click",async()=>{if(!(await ensureVaultForProfile()))return;syncCredentialDraftFromDom();state.schoolCredentials.push({name:"",url:"",username:"",password:""});renderCredentials();});
  $("#credentialList")?.addEventListener("click",event=>{const row=event.target.closest(".credential-row");if(!row)return;syncCredentialDraftFromDom();const index=Number(row.dataset.credIndex);if(event.target.closest("[data-remove-credential]")){state.schoolCredentials.splice(index,1);renderCredentials();return;}if(event.target.closest("[data-copy-user]")){copyText(state.schoolCredentials[index]?.username||"");return;}if(event.target.closest("[data-copy-pass]")){copyText(state.schoolCredentials[index]?.password||"");return;}if(event.target.closest("[data-open-credential]")){const url=state.schoolCredentials[index]?.url;if(url)window.open(url,"_blank","noopener,noreferrer");}});
  $("#directorWhatsappButton")?.addEventListener("click",()=>openWhatsapp($("#profileDirectorPhone").value));
  $("#operatorWhatsappButton")?.addEventListener("click",()=>openWhatsapp($("#profileOperatorPhone").value));
  $("#copyAnyDeskButton")?.addEventListener("click",()=>copyText($("#profileAnyDesk").value));

  $("#refreshUsers")?.addEventListener("click",loadUserManagement);
  document.addEventListener("keydown",event=>{if(event.key!=="Escape")return;if($("#statusModal")?.classList.contains("open"))closeStatusEditor();if($("#nativeReportModal")?.classList.contains("open"))closeNativeReport();if($("#syncMonitoraModal")?.classList.contains("open"))closeSyncModal();if($("#schoolProfileModal")?.classList.contains("open"))closeSchoolProfile();});
}

bindEvents();
initCustomSelectSystem();
initMotionInteractions();
startFirebase().catch(error=>{console.error(error);showOnlyGate("configGate");});
