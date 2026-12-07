importScripts("mfs-portal-core.js");

const M = globalThis.MfsPortal;
const monitora = "https://monitora.mobieduca.me";
const ticketPrefix = "mfsPortalTicket:";
const ticketLifetime = 120000;
const verifying = new Set();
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
    const inventory = await chrome.tabs.sendMessage(tab.id,{type:"MONITORA_ATTENDANCE_INVENTORY"}).catch(() => null);
    if (inventory?.home) return {id:tab.id};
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

async function verifyPortal(message,sender) {
  const ticket = message.ticket;
  if (typeof ticket !== "string" || !/^[0-9a-f-]{36}$/.test(ticket) || verifying.has(ticket)) return {ok:false};
  const page = new URL(sender.url || "about:blank");
  const expected = new URL(chrome.runtime.getURL("attendance.html"));
  if (page.href.split("?")[0] !== expected.href || page.searchParams.get("mfs") !== ticket) return {ok:false};
  verifying.add(ticket);
  try {
    const key = ticketPrefix + ticket;
    const stored = await chrome.storage.session.get(key);
    const access = stored[key];
    if (!access || access.expiresAt < Date.now() || M.origin !== message.parentOrigin
      || access.origin !== M.origin || (access.tabId != null && access.tabId !== sender.tab?.id)) return {ok:false};
    await chrome.storage.session.remove(key);
    return {ok:true};
  } finally {
    verifying.delete(ticket);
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
  if (message.type === "MFS_VERIFY_PORTAL" && inExtension) task = verifyPortal(message,sender);
  if (!task) return;
  task.then(value => reply(value || {opened:true}),error => reply({error:error.message}));
  return true;
});

chrome.runtime.onMessageExternal.addListener((message,sender,reply) => {
  if (message.type !== "MFS_PORTAL_CONNECT") return;
  (async () => {
    if (!M.matchesPortal(sender.url)) return {error:"Abra o MFS Mobi no GitHub Pages para conectar o Companion."};
    const tickets = await chrome.storage.session.getKeys();
    const existing = await chrome.storage.session.get(tickets.filter(key => key.startsWith(ticketPrefix)));
    const expired = Object.entries(existing).filter(([,access]) => access.expiresAt < Date.now()).map(([key]) => key);
    if (expired.length) await chrome.storage.session.remove(expired);
    const ticket = crypto.randomUUID();
    const access = {origin:M.origin,expiresAt:Date.now() + ticketLifetime};
    if (sender.tab?.id != null) access.tabId = sender.tab.id;
    await chrome.storage.session.set({[ticketPrefix + ticket]:access});
    const workspace = new URL(chrome.runtime.getURL("attendance.html"));
    workspace.searchParams.set("mfs",ticket);
    return {workspace:workspace.href};
  })().then(reply,error => reply({error:error.message}));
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
