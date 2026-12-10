importScripts("mfs-portal-core.js","core.js","attendance-core.js","attendance-scan.js");

const M = globalThis.MfsPortal;
const A = globalThis.MonitoraAttendance;
const monitora = "https://monitora.mobieduca.me";
const ledgerKey = "monitoraAttendance";
const scanKey = "mfsNativeScan";
let attendanceOwner = null;

async function openWorkspace(tab) {
  const url = new URL(chrome.runtime.getURL("attendance.html"));
  if (tab?.id) url.searchParams.set("origem",tab.id);
  await chrome.tabs.create({url:url.href,...(tab?.windowId == null ? {} : {windowId:tab.windowId})});
}

async function findMonitora() {
  const tabs = await chrome.tabs.query({url:monitora + "/*"});
  for (const tab of tabs.sort((a,b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))) {
    const location = new URL(tab.url);
    if (location.origin !== monitora || (location.hash.slice(1) || location.pathname).split("?")[0] !== "/") continue;
    return {id:tab.id};
  }
  return {id:null};
}

async function openJustifications(value,windowId) {
  const url = new URL(value);
  if (url.origin !== monitora || !/^#\/escola\/\d+(?=\/|[?]|$)/.test(url.hash)) {
    throw new Error("A escola não tem um endereço válido no Monitora.");
  }
  const tab = await chrome.tabs.create({url:url.href,...(windowId == null ? {} : {windowId})});
  for (let tries = 0; tries < 24; tries++) {
    try {
      await chrome.tabs.sendMessage(tab.id,{type:"MONITORA_OPEN_JUSTIFICATIONS"});
      return;
    } catch {
      await new Promise(resolve => setTimeout(resolve,300));
    }
  }
  throw new Error("Abra o ícone do Companion na aba da escola após o calendário carregar.");
}

async function loadLedger() {
  return (await chrome.storage.local.get(ledgerKey))[ledgerKey] || {schools:{},run:null};
}

async function snapshot() {
  const [model,stored] = await Promise.all([loadLedger(),chrome.storage.session.get(scanKey)]);
  let scan = stored[scanKey] || null;
  if (scan && ["starting","running"].includes(scan.status) && attendanceOwner?.id !== scan.id) {
    scan = {...scan,status:"failed",message:"A consulta anterior foi interrompida. Abra o Monitora e consulte novamente."};
  }
  let schools = model.schools;
  if (Array.isArray(model.roster)) schools = Object.fromEntries(model.roster
    .filter(school => Object.hasOwn(model.schools,school.id)).map(school => [school.id,model.schools[school.id]]));
  return {ok:true,model:{...model,schools,syncExcluded:[...A.syncExclusions(model)]},scan};
}

function reserve(owner) {
  if (attendanceOwner) throw new Error("Já existe uma consulta ou gravação em outra janela do MFS.");
  attendanceOwner = owner;
}

async function nativeScan(owner,range) {
  const set = (status,message) => chrome.storage.session.set({[scanKey]:{id:owner.id,status,message}});
  try {
    const result = await globalThis.MfsAttendanceScan.run(range,{
      scanId:owner.id,
      findSource:async () => (await findMonitora()).id,
      tabMessage:(tab,message) => chrome.tabs.sendMessage(tab,message),
      navigate:(tab,url) => chrome.tabs.update(tab,{url}),
      load:loadLedger,
      persist:model => chrome.storage.local.set({[ledgerKey]:model}),
      cancelled:() => owner.cancelled,
      onProgress:message => set("running",message)
    });
    const total = result ? result.schools.filter(school => A.schoolReadComplete(result.outcomes[school.id])).length : 0;
    if (owner.cancelled) await set("cancelled","Consulta interrompida. Escolas confirmadas: " + total + ".");
    else if (result?.complete && total === result.schools.length) {
      const skipped = result.skipped ? " Fora da consulta: " + result.skipped
        + (result.skipped === 1 ? " escola inativa." : " escolas inativas.") : "";
      const summary = !total && result.skipped ? "Nenhuma escola ativa para consultar."
        : "Consulta concluída. Escolas confirmadas: " + total + " de " + result.schools.length + ".";
      await set("completed",summary + skipped);
    } else {
      await set("failed","A sincronização foi interrompida antes da confirmação de todas as escolas.");
    }
  } catch (error) {
    await set("failed",error.message || "A consulta ao Monitora foi interrompida.");
  } finally {
    if (attendanceOwner === owner) attendanceOwner = null;
  }
}

async function beginNativeScan(message) {
  const range = A.period(message.from,message.to);
  const owner = {id:crypto.randomUUID(),kind:"native-scan",cancelled:false};
  reserve(owner);
  const scan = {id:owner.id,status:"starting",message:"Preparando a consulta ao Monitora…"};
  try {
    await chrome.storage.session.set({[scanKey]:scan});
  } catch (error) {
    attendanceOwner = null;
    throw error;
  }
  void nativeScan(owner,range).catch(error => console.warn("A consulta do Companion foi interrompida.",error));
  return {ok:true,scan};
}

function activeSchool(model,id) {
  if (typeof id !== "string" || !/^\d+$/.test(id)) throw new Error("Escola inválida.");
  if (Array.isArray(model.roster) && !model.roster.some(school => school.id === id)) {
    throw new Error("A escola não está mais na lista do Companion.");
  }
  return model.schools[id] || model.roster?.find(school => school.id === id);
}

async function setNativeSchoolSync({schoolId,active}) {
  if (typeof active !== "boolean") throw new Error("Escolha se a escola participa da sincronização.");
  const owner = {kind:"native-school-sync"};
  reserve(owner);
  try {
    const model = await loadLedger();
    const school = activeSchool(model,schoolId) || model.run?.schools?.find(item => item.id === schoolId);
    if (!school) throw new Error("Consulte a lista de escolas do Monitora antes de alterar esta preferência.");
    const excluded = A.syncExclusions(model);
    if (active) excluded.delete(schoolId);
    else excluded.add(schoolId);
    await chrome.storage.local.set({[ledgerKey]:{...model,syncExcluded:[...excluded]}});
    return await snapshot();
  } finally {
    if (attendanceOwner === owner) attendanceOwner = null;
  }
}

async function nativeRelease(message) {
  const owner = {kind:"native-release"};
  reserve(owner);
  try {
    const model = await loadLedger();
    const school = activeSchool(model,message.schoolId);
    if (!school?.entries) throw new Error("Consulte o calendário da escola antes de registrar a liberação.");
    if (!Array.isArray(message.rows) || !message.rows.length || message.rows.length > 1464) {
      throw new Error("Selecione as combinações de data e turno liberadas.");
    }
    const rows = message.rows.map(row => ({date:row.date,turn:row.turn}));
    const record = A.recordRelease(school,rows,new Date().toISOString());
    await chrome.storage.local.set({[ledgerKey]:{...model,schools:{...model.schools,[school.id]:record}}});
    return snapshot();
  } finally {
    if (attendanceOwner === owner) attendanceOwner = null;
  }
}

chrome.action.onClicked.addListener(async tab => {
  if (tab.url?.startsWith(monitora + "/")) {
    try {
      await chrome.tabs.sendMessage(tab.id,{type:"MONITORA_TOGGLE"});
      return;
    } catch {
      // The workspace also shows what to do when the Monitora tab needs a reload.
    }
  }
  await openWorkspace();
});

chrome.runtime.onMessage.addListener((message,sender,reply) => {
  const inMonitora = sender.url?.startsWith(monitora + "/") && sender.tab?.id;
  const inExtension = sender.url?.startsWith(chrome.runtime.getURL(""));
  let task;
  if (message.type === "MONITORA_OPEN_ATTENDANCE" && inMonitora) task = openWorkspace(sender.tab);
  if (message.type === "MFS_OPEN_OPTIONS" && inMonitora) task = chrome.runtime.openOptionsPage();
  if (message.type === "MFS_FIND_MONITORA" && inExtension) task = findMonitora();
  if (message.type === "MFS_OPEN_JUSTIFICATIONS" && inExtension) task = openJustifications(message.url,sender.tab?.windowId);
  if (!task) return;
  task.then(value => reply(value || {opened:true}),error => reply({error:error.message}));
  return true;
});

chrome.runtime.onMessageExternal.addListener((message,sender,reply) => {
  if (typeof message?.type !== "string" || !message.type.startsWith("MFS_NATIVE_")) return;
  (async () => {
    if (sender.frameId !== 0 || sender.tab?.id == null || !M.matchesPortal(sender.url)) {
      throw new Error("Abra a página principal do MFS Mobi no GitHub Pages para conectar o Companion.");
    }
    switch (message.type) {
      case "MFS_NATIVE_SNAPSHOT":
        return snapshot();
      case "MFS_NATIVE_SCAN":
        return beginNativeScan(message);
      case "MFS_NATIVE_CANCEL":
        if (attendanceOwner?.kind !== "native-scan" || attendanceOwner.id !== message.scanId) {
          throw new Error("Nenhuma consulta correspondente está em andamento.");
        }
        attendanceOwner.cancelled = true;
        return {ok:true};
      case "MFS_NATIVE_RELEASE":
        return nativeRelease(message);
      case "MFS_NATIVE_SET_SCHOOL_SYNC":
        return setNativeSchoolSync(message);
      case "MFS_NATIVE_JUSTIFICATIONS": {
        const school = activeSchool(await loadLedger(),message.schoolId);
        if (!school?.url) throw new Error("A escola não tem endereço no Monitora.");
        await openJustifications(school.url,sender.tab.windowId);
        return {ok:true};
      }
      default:
        throw new Error("Operação não reconhecida pelo Companion.");
    }
  })().then(reply,error => reply({ok:false,error:error.message || "O Companion não conseguiu concluir a operação."}));
  return true;
});

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "mfs-attendance-lock" || port.sender?.url?.split("?")[0] !== chrome.runtime.getURL("attendance.html")) return;
  const granted = !attendanceOwner;
  if (granted) attendanceOwner = port;
  port.onDisconnect.addListener(() => {
    if (attendanceOwner === port) attendanceOwner = null;
  });
  port.onMessage.addListener(message => {
    if (message.type === "ping") port.postMessage({held:attendanceOwner === port});
  });
  port.postMessage({granted});
});
