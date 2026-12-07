const CONFIG = window.MFS_FIREBASE_CONFIG || {};
const FIREBASE = CONFIG.firebase || {};
const state = {
  user:null,
  profile:null,
  tasks:{},
  schools:{},
  assistantEvents:{},
  assistantSettings:{waterIntervalMinutes:90,lastWaterAt:null},
  schoolProfileId:null,
  schoolCredentials:[],
  vaultPassphrase:null
};
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const subscriptions = [];
const compare = new Intl.Collator("pt-BR", { sensitivity:"base" });
let sdk, auth, db, toastTimer, clockTimer, alertTimer;
let revision = 0;
let currentProfileRequest = 0;
let directoryStatus = "Carregando cadastros.";
let vaultProfileLoaded = false;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(label, handler) {
  const control = element("button",label);
  control.type = "button";
  control.onclick = handler;
  return control;
}

function gate(id) {
  for (const name of ["loadingGate","configGate","loginGate","pendingGate","appShell"]) {
    document.getElementById(name).hidden = name !== id;
  }
}

async function startFirebase() {
  if (!configured()) {
    gate("configGate");
    return;
  }
  gate("loadingGate");
  try {
    const base = "https://www.gstatic.com/firebasejs/12.19.0/firebase-";
    sdk = Object.assign({},...(await Promise.all(["app","auth","firestore","app-check"].map(name => import(base + name + ".js")))));
    const app = sdk.initializeApp(FIREBASE);
    auth = sdk.getAuth(app);
    db = sdk.getFirestore(app);
    if (CONFIG.appCheckSiteKey) {
      sdk.initializeAppCheck(app,{
        provider:new sdk.ReCaptchaEnterpriseProvider(CONFIG.appCheckSiteKey),
        isTokenAutoRefreshEnabled:true
      });
    }
    await sdk.setPersistence(auth, CONFIG.sessionOnly === false ? sdk.browserLocalPersistence : sdk.browserSessionPersistence);
    sdk.onAuthStateChanged(auth, handleAuthState);
  } catch (error) {
    console.error("Firebase:",error);
    $("#configMessage").textContent = "Não foi possível conectar ao Firebase. Confira a conexão e a configuração do projeto.";
    $("#retryConfig").hidden = false;
    gate("configGate");
  }
}

function resetSession() {
  while (subscriptions.length) subscriptions.pop()();
  clearInterval(clockTimer);
  clearInterval(alertTimer);
  state.profile = null;
  state.schools = Object.create(null);
  state.tasks = Object.create(null);
  state.assistantEvents = Object.create(null);
  state.assistantSettings = {waterIntervalMinutes:90,lastWaterAt:null};
  state.vaultPassphrase = null;
  closeSchool();
  for (const id of ["directoryList","taskList","calendarAlerts","accessRequestList","authorizedUserList"]) {
    document.getElementById(id).replaceChildren();
  }
}

async function handleAuthState(user) {
  const request = ++revision;
  resetSession();
  state.user = user;
  if (!user) {
    gate("loginGate");
    return;
  }
  gate("loadingGate");
  try {
    const profile = await sdk.getDoc(sdk.doc(db,"users",user.uid));
    if (request !== revision) return;
    if (profile.exists() && profile.data().active === true) {
      state.profile = profile.data();
      enterRoutine();
      return;
    }
    await sdk.setDoc(sdk.doc(db,"accessRequests",user.uid), {
      uid:user.uid,email:user.email || "",displayName:user.displayName || "",
      photoURL:user.photoURL || "",requestedAt:sdk.serverTimestamp()
    },{merge:true});
  } catch (error) {
    if (request !== revision) return;
    console.error("Acesso:",error);
    showToast("Não foi possível validar o acesso ao Firebase.");
  }
  if (request !== revision) return;
  $("#pendingUserName").textContent = user.displayName || "Usuário Google";
  $("#pendingUserEmail").textContent = user.email || "";
  $("#pendingUserUid").textContent = user.uid;
  gate("pendingGate");
}

function watch(ref, accept, fail = error => console.error("Firebase:",error)) {
  subscriptions.push(sdk.onSnapshot(ref,accept,fail));
}

function keyedRows(snapshot) {
  const result = Object.create(null);
  snapshot.forEach(item => { result[item.id] = {...item.data(),id:item.id}; });
  return result;
}

function enterRoutine() {
  $("#userName").textContent = state.profile.displayName || state.user.displayName || state.user.email || "Usuário";
  $("#userRole").textContent = isAdmin() ? "Administrador" : "Técnico";
  $$(".admin-only").forEach(element => { element.hidden = !isAdmin(); });
  $("#taskDateInput").value ||= localISODate();
  $("#eventDateInput").value ||= localISODate();
  gate("appShell");
  openView("assistant");
  directoryStatus = "Carregando cadastros.";
  renderDirectory();
  renderTasks();
  renderCalendarAlerts();
  watch(sdk.collection(db,"schools"), result => {
    state.schools = keyedRows(result);
    directoryStatus = "";
    renderDirectory();
  },error => {
    console.error("Cadastro:",error);
    directoryStatus = "Não foi possível carregar o diretório do Firebase.";
    renderDirectory();
  });
  watch(sdk.doc(db,"users",state.user.uid,"settings","assistant"), result => {
    state.assistantSettings = {waterIntervalMinutes:90,lastWaterAt:null,...(result.exists() ? result.data() : {})};
    const interval = String(state.assistantSettings.waterIntervalMinutes);
    $("#waterIntervalSelect").value = ["60","90","120"].includes(interval) ? interval : "90";
    renderWaterStatus();
  });
  watch(sdk.collection(db,"users",state.user.uid,"tasks"), result => {
    state.tasks = keyedRows(result);
    renderTasks();
  });
  watch(sdk.collection(db,"assistantEvents"), result => {
    state.assistantEvents = keyedRows(result);
    renderCalendarAlerts();
  });
  tickRoutine();
  clockTimer = setInterval(tickRoutine,1000);
  alertTimer = setInterval(checkAlerts,30_000);
  checkAlerts();
}

function openView(view) {
  if (view === "users" && !isAdmin()) return;
  $$("[data-view-panel]").forEach(panel => { panel.hidden = panel.dataset.viewPanel !== view; });
  $$("[data-view]").forEach(control => control.setAttribute("aria-pressed",String(control.dataset.view === view)));
  if (view === "users") loadUserManagement();
}

function saveAssistantSetting(data) {
  return sdk.setDoc(sdk.doc(db,"users",state.user.uid,"settings","assistant"),{
    ...data,updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid
  },{merge:true});
}

let previousMinute = "";
function tickRoutine() {
  const now = new Date();
  const name = (state.profile?.displayName || state.user?.displayName || "").split(" ")[0];
  const greeting = greetingByTime(now);
  $("#assistantGreeting").textContent = greeting.charAt(0).toUpperCase() + greeting.slice(1) + (name ? ", " + name : "");
  $("#assistantClockTime").textContent = formatClock(now);
  $("#assistantClockDate").textContent = formatLongDate(now);
  renderWaterStatus();
  const minute = revision + ":" + localISODate(now) + ":" + formatClock(now).slice(0,5);
  if (previousMinute === minute) return;
  previousMinute = minute;
  const next = workRoutineFor(now).find(slot => hhmmToMinutes(slot.time) >= minutesOfDay(now));
  $("#assistantNextText").textContent = next ? next.time + " · " + next.title : "Expediente encerrado";
  renderRoutineTimeline();
  renderTasks();
  renderCalendarAlerts();
}

function notifyOnce(key,title,detail) {
  const marker = "mfs-routine:" + state.user.uid + ":" + key;
  if (sessionStorage.getItem(marker)) return;
  sessionStorage.setItem(marker,"1");
  showToast(detail || title);
  if ("Notification" in window && Notification.permission === "granted") {
    try { new Notification(title,{body:detail}); } catch (error) { console.warn("Notificação:",error); }
  }
}

function checkAlerts() {
  if (!state.user || !state.profile) return;
  const now = new Date();
  const date = localISODate(now);
  const hm = formatClock(now).slice(0,5);
  for (const item of workRoutineFor(now)) {
    if (item.time === hm) notifyOnce(date + ":" + item.key,item.title,item.detail);
  }
  if (waterDueInfo().due) notifyOnce("agua:" + Math.floor(now.getTime()/1_800_000),"Hora de beber água","Registre o próximo copo na sua rotina.");
  for (const task of Object.values(state.tasks)) {
    if (!task.done && task.dueDate === date && task.dueTime === hm) {
      notifyOnce(date + ":" + task.id + ":" + hm,"Tarefa agendada",task.title);
    }
  }
}

function renderCalendarAlerts() {
  const now = new Date();
  const today = localISODate(now);
  now.setDate(now.getDate()+1);
  const tomorrow = localISODate(now);
  const events = Object.values(state.assistantEvents)
    .filter(event => event.active !== false && [today,tomorrow].includes(event.date))
    .sort((a,b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  $("#calendarAlerts").replaceChildren(...(events.length ? events.map(event => {
    const row = element("div",null,"calendar-alert");
    row.append(element("strong",event.title),element("span",[event.date === today ? "Hoje" : "Amanhã",event.time].filter(Boolean).join(" · ")));
    return row;
  }) : [element("p","Nenhum evento compartilhado.","muted")]));
}

function schoolMeta(school) {
  return [school.area,school.city,school.inep ? "INEP " + school.inep : ""].filter(Boolean).join(" · ");
}

function renderDirectory() {
  const query = normalizeText($("#directorySearch").value);
  const schools = Object.values(state.schools).filter(school => normalizeText([school.name,school.city,school.area,school.inep,school.id].join(" ")).includes(query))
    .sort((a,b) => compare.compare(a.name || a.id,b.name || b.id));
  $("#directoryStatus").textContent = directoryStatus || (schools.length === 1 ? "1 escola encontrada" : schools.length + " escolas encontradas");
  $("#directoryList").replaceChildren(...schools.map(school => {
    const card = element("li",null,"card");
    const opener = action("Abrir cadastro",() => safely(() => openSchool(school)));
    opener.setAttribute("aria-label","Abrir cadastro de " + (school.name || school.id));
    card.append(element("strong",school.name || school.id),element("p",schoolMeta(school),"muted"),opener);
    return card;
  }));
}

const profileFields = {
  directorName:"profileDirectorName",directorPhone:"profileDirectorPhone",
  operatorName:"profileOperatorName",operatorPhone:"profileOperatorPhone",
  anydeskId:"profileAnyDesk",notes:"profileNotes"
};

function openProfileTab(tab) {
  $$("[data-profile-tab]").forEach(control => control.setAttribute("aria-pressed",String(control.dataset.profileTab === tab)));
  $$("[data-profile-panel]").forEach(panel => { panel.hidden = panel.dataset.profilePanel !== tab; });
}

async function openSchool(school) {
  const request = ++currentProfileRequest;
  const saved = await sdk.getDoc(sdk.doc(db,"schoolProfiles",school.id));
  if (request !== currentProfileRequest) return;
  state.schoolProfileId = school.id;
  state.schoolCredentials = [];
  vaultProfileLoaded = false;
  const data = saved.exists() ? saved.data() : {};
  $("#profileSchoolName").textContent = school.name || school.id;
  $("#profileSchoolMeta").textContent = schoolMeta(school);
  for (const [key,id] of Object.entries(profileFields)) document.getElementById(id).value = data[key] || "";
  openProfileTab("contacts");
  renderCredentials();
  if (!$("#schoolProfileModal").open) $("#schoolProfileModal").showModal();
  if (state.vaultPassphrase) await loadVaultProfile();
}

function closeSchool() {
  currentProfileRequest++;
  state.schoolProfileId = null;
  state.schoolCredentials = [];
  vaultProfileLoaded = false;
  $("#credentialList").replaceChildren();
  $("#profileFeedback").textContent = "";
  for (const id of Object.values(profileFields)) document.getElementById(id).value = "";
  if ($("#schoolProfileModal").open) $("#schoolProfileModal").close();
}

async function loadVaultProfile() {
  const id = state.schoolProfileId;
  const request = currentProfileRequest;
  const passphrase = state.vaultPassphrase;
  const secret = await sdk.getDoc(sdk.doc(db,"schoolSecrets",id));
  const data = secret.exists() ? await decryptVaultPayload(secret.data(),passphrase) : {};
  if (request !== currentProfileRequest || passphrase !== state.vaultPassphrase) return false;
  state.schoolCredentials = Array.isArray(data.credentials) ? data.credentials : [];
  vaultProfileLoaded = true;
  renderCredentials();
  return true;
}

async function unlockProfileVault() {
  if (vaultProfileLoaded) return true;
  const id = state.schoolProfileId;
  if (!id) return false;
  const request = currentProfileRequest;
  if (!state.vaultPassphrase && !(await unlockVault())) return false;
  if (request !== currentProfileRequest) return false;
  return loadVaultProfile();
}

async function saveSchool() {
  const schoolId = state.schoolProfileId;
  const request = currentProfileRequest;
  if (!schoolId) return;
  const profile = Object.fromEntries(Object.entries(profileFields).map(([field,id]) => [field,document.getElementById(id).value.trim()]));
  const batch = sdk.writeBatch(db);
  const updated = {updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid};
  batch.set(sdk.doc(db,"schoolProfiles",schoolId),{schoolId,...profile,...updated},{merge:true});
  if (vaultProfileLoaded && state.vaultPassphrase) {
    const secret = await encryptVaultPayload({credentials:state.schoolCredentials},state.vaultPassphrase);
    if (request !== currentProfileRequest) return;
    batch.set(sdk.doc(db,"schoolSecrets",schoolId),{schoolId,...secret,...updated},{merge:true});
  }
  batch.set(sdk.doc(sdk.collection(db,"auditLogs")),{
    type:"school_profile_updated",schoolId,createdAt:sdk.serverTimestamp(),createdBy:state.user.uid,createdByEmail:state.user.email || ""
  });
  await batch.commit();
  if (request !== currentProfileRequest) return;
  closeSchool();
  showToast("Perfil da escola salvo.");
}

function renderCredentials() {
  $("#vaultStatusText").textContent = vaultProfileLoaded ? "Cofre desbloqueado nesta sessão" : "Cofre bloqueado";
  $("#unlockVaultButton").disabled = vaultProfileLoaded;
  const rows = state.schoolCredentials.map((credential,index) => {
    const row = element("div",null,"credential-row");
    const fields = element("div",null,"credential-grid");
    for (const [name,caption] of [["name","Plataforma"],["url","Endereço"],["username","Login"],["password","Senha"]]) {
      const label = element("label",caption);
      const input = element("input");
      input.type = name === "password" ? "password" : "text";
      input.autocomplete = "off";
      input.value = credential[name] || "";
      input.oninput = () => { credential[name] = input.value; };
      label.append(input);
      fields.append(label);
    }
    const actions = element("div",null,"credential-copy-row");
    actions.append(
      action("Abrir plataforma",() => {
        try {
          const url = new URL(credential.url);
          if (!["http:","https:"].includes(url.protocol)) throw new Error("Invalid scheme");
          window.open(url.href,"_blank","noopener,noreferrer");
        } catch { showToast("Informe um endereço HTTP ou HTTPS."); }
      }),
      action("Copiar login",() => safely(() => copyText(credential.username || ""))),
      action("Copiar senha",() => safely(() => copyText(credential.password || ""))),
      action("Remover plataforma",() => { state.schoolCredentials.splice(index,1); renderCredentials(); })
    );
    row.append(fields,actions);
    return row;
  });
  $("#credentialList").replaceChildren(...(rows.length ? rows : [
    element("p",vaultProfileLoaded ? "Nenhum acesso cadastrado." : "Desbloqueie para ver os acessos.","muted")
  ]));
}

async function copyText(text) {
  await navigator.clipboard.writeText(text);
  showToast("Copiado.");
}

async function safely(work) {
  try { await work(); }
  catch (error) { console.error("MFS:",error); showToast("Não foi possível concluir a ação."); }
}

function bindEvents() {
  $("#retryConfig").onclick = () => location.reload();
  $("#googleLoginButton").onclick = () => safely(async () => {
    const provider = new sdk.GoogleAuthProvider();
    provider.setCustomParameters({prompt:"select_account"});
    await sdk.signInWithPopup(auth,provider);
  });
  $("#pendingLogoutButton").onclick = $("#userMenuButton").onclick = () => safely(() => sdk.signOut(auth));
  $$("[data-view]").forEach(control => { control.onclick = () => openView(control.dataset.view); });
  $$("[data-profile-tab]").forEach(control => { control.onclick = () => openProfileTab(control.dataset.profileTab); });
  $("#directorySearch").oninput = renderDirectory;
  $("#refreshUsers").onclick = loadUserManagement;
  $("#notificationButton").onclick = () => safely(requestBrowserNotifications);
  $("#waterDoneButton").onclick = () => safely(registerWater);
  $("#waterIntervalSelect").onchange = () => safely(() => saveAssistantSetting({waterIntervalMinutes:Number($("#waterIntervalSelect").value)}));
  $("#taskForm").onsubmit = event => { event.preventDefault(); safely(addTask); };
  $("#eventForm").onsubmit = event => { event.preventDefault(); safely(addAssistantEvent); };
  $("#taskList").onclick = event => {
    const toggle = event.target.closest("[data-task-toggle]");
    const remove = event.target.closest("[data-task-delete]");
    if (toggle) safely(() => toggleTask(toggle.dataset.taskToggle));
    if (remove && confirm("Excluir esta tarefa?")) safely(() => deleteTaskById(remove.dataset.taskDelete));
  };
  $("#closeSchoolProfile").onclick = $("#cancelSchoolProfile").onclick = closeSchool;
  $("#schoolProfileModal").addEventListener("cancel",event => { event.preventDefault(); closeSchool(); });
  $("#saveSchoolProfile").onclick = async () => {
    $("#saveSchoolProfile").disabled = true;
    try { await safely(saveSchool); } finally { $("#saveSchoolProfile").disabled = false; }
  };
  $("#unlockVaultButton").onclick = () => safely(unlockProfileVault);
  $("#addCredentialButton").onclick = () => safely(async () => {
    if (!(await unlockProfileVault())) return;
    state.schoolCredentials.push({name:"",url:"",username:"",password:""});
    renderCredentials();
  });
  $("#directorWhatsappButton").onclick = () => openWhatsapp($("#profileDirectorPhone").value);
  $("#operatorWhatsappButton").onclick = () => openWhatsapp($("#profileOperatorPhone").value);
  $("#copyAnyDeskButton").onclick = () => safely(() => copyText($("#profileAnyDesk").value));
}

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

function showToast(message) {
  if ($("#schoolProfileModal").open) {
    $("#profileFeedback").textContent = message;
    return;
  }
  const toast = $("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
}

function isAdmin() {
  return state.profile?.active === true && state.profile?.role === "admin";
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

function greetingByTime(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "bom dia";
  if (hour >= 12 && hour < 18) return "boa tarde";
  return "boa noite";
}

function pad2(value) { return String(value).padStart(2,"0"); }

function minutesOfDay(date = new Date()) { return date.getHours()*60 + date.getMinutes(); }

function hhmmToMinutes(value) { const [h,m] = value.split(":").map(Number); return h*60+m; }

function formatClock(date = new Date()) { return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`; }

function formatLongDate(date = new Date()) { return new Intl.DateTimeFormat("pt-BR",{weekday:"long",day:"2-digit",month:"long",year:"numeric"}).format(date); }

function taskDueStamp(task) { return `${task.dueDate || "9999-12-31"}T${task.dueTime || "23:59"}`; }

function renderTasks() {
  if (!$("#taskList")) return;
  const nowStamp = `${localISODate()}T${pad2(new Date().getHours())}:${pad2(new Date().getMinutes())}`;
  const tasks = Object.values(state.tasks).sort((a,b)=>Number(a.done)-Number(b.done) || taskDueStamp(a).localeCompare(taskDueStamp(b)));
  const openCount = tasks.filter(t=>!t.done).length;
  $("#taskCount").textContent = String(openCount);
  $("#taskList").innerHTML = tasks.length ? tasks.map(task=>{
    const overdue=!task.done && taskDueStamp(task)<nowStamp;
    return `<div class="task-item ${task.done?"done":""}"><button class="task-check" type="button" data-task-toggle="${escapeHtml(task.id)}" title="${task.done?"Reabrir":"Concluir"}">${task.done?"✓":""}</button><div class="task-copy"><strong>${escapeHtml(task.title||"Tarefa")}</strong><small class="${overdue?"task-overdue":""}">${task.dueDate?formatDateBR(task.dueDate):"Sem data"}${task.dueTime?` · ${escapeHtml(task.dueTime)}`:""}${overdue?" · ATRASADA":""}</small></div><button class="task-delete" type="button" data-task-delete="${escapeHtml(task.id)}" title="Excluir">×</button></div>`;
  }).join("") : `<div class="assistant-loading">Nenhuma tarefa aberta. Bom sinal.</div>`;
}

async function addTask() {
  const title=$("#taskTitleInput")?.value.trim(); if(!title){showToast("Digite uma tarefa.");return;}
  const dueDate=$("#taskDateInput")?.value||""; const dueTime=$("#taskTimeInput")?.value||"";
  await sdk.addDoc(sdk.collection(db,"users",state.user.uid,"tasks"),{title,dueDate,dueTime,done:false,createdAt:sdk.serverTimestamp(),updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid});
  $("#taskTitleInput").value=""; showToast("Tarefa adicionada ao Assistente.");
}

async function toggleTask(taskId){const task=state.tasks[taskId];if(!task)return;await sdk.updateDoc(sdk.doc(db,"users",state.user.uid,"tasks",taskId),{done:!task.done,updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid});}

async function deleteTaskById(taskId){await sdk.deleteDoc(sdk.doc(db,"users",state.user.uid,"tasks",taskId));}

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

async function requestBrowserNotifications(){if(!("Notification" in window)){showToast("Este navegador não oferece notificações Web.");return;}const result=await Notification.requestPermission();showToast(result==="granted"?"Notificações ativadas.":"Notificações não foram autorizadas.");}

function waterDueInfo(){const interval=Number(state.assistantSettings?.waterIntervalMinutes||90);const last=state.assistantSettings?.lastWaterAt?new Date(state.assistantSettings.lastWaterAt):null;const now=new Date();if(!last)return{due:true,next:null,minutes:0};const next=new Date(last.getTime()+interval*60000);return{due:now>=next,next,minutes:Math.max(0,Math.ceil((next-now)/60000))};}

function renderWaterStatus(){if(!$("#waterStatusText"))return;const info=waterDueInfo();if(info.due){$("#waterStatusText").textContent="Hora de beber água. Registre quando beber para reiniciar o lembrete.";}else{$("#waterStatusText").textContent=`Próximo lembrete em aproximadamente ${info.minutes} min · ${pad2(info.next.getHours())}:${pad2(info.next.getMinutes())}.`;}}

async function registerWater(){await saveAssistantSetting({lastWaterAt:new Date().toISOString(),waterIntervalMinutes:Number($("#waterIntervalSelect").value||90)});showToast("Água registrada. Próximo lembrete programado.");}

async function addAssistantEvent(){if(!isAdmin())return;const title=$("#eventTitleInput")?.value.trim(),date=$("#eventDateInput")?.value,time=$("#eventTimeInput")?.value||"";if(!title||!date){showToast("Informe título e data do evento.");return;}await sdk.addDoc(sdk.collection(db,"assistantEvents"),{title,date,time,active:true,createdAt:sdk.serverTimestamp(),createdBy:state.user.uid,updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid});$("#eventTitleInput").value="";showToast("Evento compartilhado adicionado.");}

function onlyDigits(value){return String(value||"").replace(/\D/g,"");}

function openWhatsapp(phone){const digits=onlyDigits(phone);if(!digits){showToast("Informe um número de WhatsApp.");return;}window.open(`https://wa.me/${digits}`,"_blank","noopener,noreferrer");}

function bytesToBase64(bytes){let binary="";bytes.forEach(b=>binary+=String.fromCharCode(b));return btoa(binary);}

function base64ToBytes(value){const binary=atob(value);return Uint8Array.from(binary,c=>c.charCodeAt(0));}

async function deriveVaultKey(passphrase,salt){const enc=new TextEncoder();const material=await crypto.subtle.importKey("raw",enc.encode(passphrase),"PBKDF2",false,["deriveKey"]);return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:250000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);}

async function encryptVaultPayload(payload,passphrase){const salt=crypto.getRandomValues(new Uint8Array(16));const iv=crypto.getRandomValues(new Uint8Array(12));const key=await deriveVaultKey(passphrase,salt);const data=new TextEncoder().encode(JSON.stringify(payload));const cipher=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},key,data));return{version:1,salt:bytesToBase64(salt),iv:bytesToBase64(iv),ciphertext:bytesToBase64(cipher)};}

async function decryptVaultPayload(secret,passphrase){const salt=base64ToBytes(secret.salt),iv=base64ToBytes(secret.iv),cipher=base64ToBytes(secret.ciphertext);const key=await deriveVaultKey(passphrase,salt);const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv},key,cipher);return JSON.parse(new TextDecoder().decode(clear));}

async function unlockVault() {
  const request = currentProfileRequest;
  const ref = sdk.doc(db,"vault","config");
  const snapshot = await sdk.getDoc(ref);
  if (request !== currentProfileRequest) return false;
  if (!snapshot.exists() && !isAdmin()) {
    showToast("Um administrador precisa inicializar o cofre.");
    return false;
  }
  const passphrase = prompt(snapshot.exists() ? "Senha mestre do cofre MFS:" : "Crie uma senha mestre com pelo menos 10 caracteres.");
  if (!passphrase) return false;
  if (snapshot.exists()) {
    try {
      if (!(await decryptVaultPayload(snapshot.data(),passphrase)).ok) throw new Error("Invalid verifier");
    } catch {
      showToast("Senha mestre incorreta.");
      return false;
    }
  } else {
    if (passphrase.length < 10 || prompt("Repita a senha mestre.") !== passphrase) {
      showToast("Use pelo menos 10 caracteres e confirme o mesmo valor.");
      return false;
    }
    const verifier = await encryptVaultPayload({ok:true,label:"MFS_VAULT"},passphrase);
    if (request !== currentProfileRequest) return false;
    await sdk.runTransaction(db,async transaction => {
      if ((await transaction.get(ref)).exists()) throw new Error("O cofre já foi inicializado.");
      transaction.set(ref,{...verifier,createdAt:sdk.serverTimestamp(),createdBy:state.user.uid,updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid});
    });
  }
  if (request !== currentProfileRequest) return false;
  state.vaultPassphrase = passphrase;
  showToast("Cofre desbloqueado nesta sessão.");
  return true;
}

async function loadUserManagement() {
  if(!isAdmin())return;
  const request = revision;
  try {
    const [requestsSnap,usersSnap]=await Promise.all([sdk.getDocs(sdk.collection(db,"accessRequests")),sdk.getDocs(sdk.collection(db,"users"))]);
    if (request !== revision || !isAdmin()) return;
    const requests=[]; requestsSnap.forEach(s=>requests.push({uid:s.id,...s.data()}));
    const users=[]; usersSnap.forEach(s=>users.push({uid:s.id,...s.data()}));
    renderAccessRequests(requests);
    renderAuthorizedUsers(users);
  } catch(error) { console.error(error); showToast("Não foi possível carregar os usuários."); }
}

function renderAccessRequests(requests) {
  $("#requestCount").textContent=String(requests.length);
  $("#accessRequestList").innerHTML=requests.length?requests.map(req=>`<div class="access-item"><div class="access-identity"><img class="access-avatar" src="${escapeHtml(req.photoURL||"")}" alt="" ><div class="access-copy"><strong>${escapeHtml(req.displayName||"Usuário Google")}</strong><span>${escapeHtml(req.email||"")}</span><small>${escapeHtml(req.uid)}</small></div></div><div class="access-actions"><select data-role-for="${escapeHtml(req.uid)}"><option value="tecnico">Técnico</option><option value="admin">Administrador</option></select><button class="mini-button approve" type="button" data-approve-user="${escapeHtml(req.uid)}">Aprovar</button></div></div>`).join(""):`<div class="empty-preview small-empty"><strong>Nenhuma solicitação pendente</strong></div>`;
  $$('[data-approve-user]').forEach(button=>button.addEventListener('click',()=>approveUser(button.dataset.approveUser,requests.find(r=>r.uid===button.dataset.approveUser))));

}

function renderAuthorizedUsers(users) {
  users.sort((a,b)=>(a.displayName||a.email||"").localeCompare(b.displayName||b.email||"","pt-BR"));
  $("#authorizedUserList").innerHTML=users.length?users.map(user=>{const self=user.uid===state.user.uid;return `<div class="access-item"><div class="access-identity"><img class="access-avatar" src="${escapeHtml(user.photoURL||"")}" alt="" ><div class="access-copy"><strong>${escapeHtml(user.displayName||user.email||user.uid)}</strong><span>${escapeHtml(user.email||"")}</span><small><span class="role-badge ${user.active===false?"inactive":""}">${user.active===false?'Bloqueado':escapeHtml(user.role || 'tecnico')}</span></small></div></div><div class="access-actions"><select data-change-role="${escapeHtml(user.uid)}" ${self?"disabled":""}><option value="tecnico" ${user.role!=="admin"?"selected":""}>Técnico</option><option value="admin" ${user.role==="admin"?"selected":""}>Administrador</option></select><button class="mini-button ${user.active===false?"approve":"danger"}" type="button" data-toggle-user="${escapeHtml(user.uid)}" data-active="${user.active!==false}" ${self?"disabled":""}>${user.active===false?"Reativar":"Bloquear"}</button></div></div>`;}).join(""):`<div class="empty-preview small-empty"><strong>Nenhum usuário cadastrado</strong></div>`;
  $$('[data-change-role]').forEach(select=>select.addEventListener('change',()=>changeUserRole(select.dataset.changeRole,select.value)));
  $$('[data-toggle-user]').forEach(button=>button.addEventListener('click',()=>toggleUser(button.dataset.toggleUser,button.dataset.active==="true")));

}

async function approveUser(uid,request) {
  if(!isAdmin()||!request)return;
  const role=$(`[data-role-for="${CSS.escape(uid)}"]`)?.value||"tecnico";
  try {
    const batch = sdk.writeBatch(db);
    batch.set(sdk.doc(db,"users",uid),{uid,email:request.email||"",displayName:request.displayName||"",photoURL:request.photoURL||"",role,active:true,createdAt:sdk.serverTimestamp(),updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid},{merge:true});
    batch.delete(sdk.doc(db,"accessRequests",uid));
    batch.set(sdk.doc(sdk.collection(db,"auditLogs")),{type:"user_approved",targetUid:uid,role,createdAt:sdk.serverTimestamp(),createdBy:state.user.uid,createdByEmail:state.user.email||""});
    await batch.commit();
    showToast("Usuário aprovado."); await loadUserManagement();
  } catch(error){console.error(error);showToast("Não foi possível aprovar o usuário.");}
}

async function changeUserRole(uid,role) {
  if(!isAdmin()||uid===state.user.uid)return;
  try { await sdk.updateDoc(sdk.doc(db,"users",uid),{role,updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid}); showToast("Perfil atualizado."); await loadUserManagement(); }
  catch(error){console.error(error);showToast("Não foi possível alterar o perfil.");}
}

async function toggleUser(uid,currentlyActive) {
  if(!isAdmin()||uid===state.user.uid)return;
  try { await sdk.updateDoc(sdk.doc(db,"users",uid),{active:!currentlyActive,updatedAt:sdk.serverTimestamp(),updatedBy:state.user.uid}); showToast(!currentlyActive?"Usuário reativado.":"Usuário bloqueado."); await loadUserManagement(); }
  catch(error){console.error(error);showToast("Não foi possível atualizar o acesso.");}
}

bindEvents();
startFirebase();
