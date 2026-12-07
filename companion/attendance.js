(async () => {
  const A = globalThis.MonitoraAttendance;
  const C = globalThis.MonitoraCore;
  const $ = id => document.getElementById(id);
  const query = new URL(location.href).searchParams;
  let source = Number(query.get("origem"));
  const storageKey = "monitoraAttendance";
  const lockName = "monitora-attendance";
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const timestamp = time => new Date(time).toLocaleString("pt-BR", {dateStyle:"short",timeStyle:"short"});
  const monthFormat = new Intl.DateTimeFormat("pt-BR", {month:"long",year:"numeric",timeZone:"UTC"});
  const hostDate = new Intl.DateTimeFormat("sv-SE", {timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  let model = {schools:{},run:null};
  let range = A.period(hostDate.slice(0, 7) + "-01", hostDate);
  let schoolId = null;
  let view = "calendar";
  let selected = new Set();
  let selectedDate = null;
  let running = false;
  let cancelled = false;
  let releaseRequest = null;
  let imageRequest = null;
  let canWrite = true;

  if (location.protocol === "chrome-extension:" && window.parent !== window) {
    const parentOrigin = location.ancestorOrigins?.[0];
    const ticket = query.get("mfs");
    const access = ticket && location.ancestorOrigins.length === 1
      && await chrome.runtime.sendMessage({type:"MFS_VERIFY_PORTAL",ticket,parentOrigin}).catch(() => null);
    if (!access?.ok) {
      const main = document.querySelector("main");
      const message = document.createElement("p");
      message.textContent = "Conexão expirada. Reconecte o MFS Companion.";
      main.replaceChildren(message);
      return;
    }
    document.body.classList.add("embedded");
    window.parent.postMessage({type:"MFS_WORKSPACE_READY"},parentOrigin);
  }

  function element(tag, content, className) {
    const node = document.createElement(tag);
    if (content != null) node.textContent = content;
    if (className) node.className = className;
    return node;
  }

  function say(text) {
    $("status").textContent = text;
  }

  async function load() {
    return (await chrome.storage.local.get(storageKey))[storageKey] || {schools:{},run:null};
  }

  async function persist(next) {
    if (!canWrite) throw new Error("O Companion foi desconectado. Reabra a área de frequência e tente novamente.");
    await chrome.storage.local.set({[storageKey]:next});
    model = next;
  }

  async function withAttendanceLock(work) {
    const busy = "Já existe uma consulta ou gravação em outra janela do MFS.";
    if (location.protocol !== "chrome-extension:") {
      return navigator.locks.request(lockName,{ifAvailable:true},lock => {
        if (!lock) throw new Error(busy);
        return work();
      });
    }
    const port = chrome.runtime.connect({name:"mfs-attendance-lock"});
    let heartbeat;
    try {
      await new Promise((resolve,reject) => {
        port.onMessage.addListener(message => {
          if (message.granted === true) resolve();
          if (message.granted === false) reject(new Error(busy));
          if (message.held === false) canWrite = false;
        });
        port.onDisconnect.addListener(() => {
          canWrite = false;
          reject(new Error("O Companion foi desconectado. Tente novamente."));
        });
      });
      canWrite = true;
      heartbeat = setInterval(() => {
        if (canWrite) port.postMessage({type:"ping"});
      },10000);
      return await work();
    } finally {
      clearInterval(heartbeat);
      port.disconnect();
    }
  }

  function actionError(error) {
    say(error.message || String(error));
  }

  function fitRun() {
    const run = model.run;
    return run && run.range.from === range.from && run.range.to === range.to ? run : null;
  }

  function summary(id) {
    const record = model.schools[id];
    const outcome = fitRun()?.outcomes[id];
    const last = record?.lastScan;
    const matches = last?.from === range.from && last?.to === range.to;
    const items = record ? A.calendar(record, range).map(item => ({
      ...item, current:item.current && (outcome ? !outcome.error : !fitRun())
    })) : [];
    const pending = items.filter(item => item.current && A.pending(item.status));
    return {record, outcome, last, matches, items, pending};
  }

  function schoolNote(info) {
    const {last, matches, outcome, items} = info;
    if (outcome?.error) return "Consulta com falha. " + outcome.error;
    if (!last) return "Ainda sem leitura deste calendário.";
    const parts = ["Última leitura em " + timestamp(last.time) + "."];
    if (!matches) parts.push("O último recorte desta escola foi de " + A.formatDate(last.from) + " a " + A.formatDate(last.to) + ".");
    if (outcome?.missing?.length) parts.push("Meses sem leitura: " + outcome.missing.map(formatMonth).join(", ") + ".");
    if (last.unknown) parts.push(last.unknown + " marcação(ões) sem classificação.");
    const unresolved = items.filter(item => !item.current && A.pending(item.status)).length;
    if (unresolved) parts.push(unresolved + " pendência(s) anterior(es) sem nova confirmação neste recorte.");
    return parts.join(" ");
  }

  function formatMonth(month) {
    const caption = monthFormat.format(new Date(month + "-01T00:00:00Z"));
    return caption.charAt(0).toUpperCase() + caption.slice(1);
  }

  function listSchools() {
    if (model.roster) return model.roster;
    const run = fitRun();
    return run ? run.schools : A.schoolQueue(Object.values(model.schools));
  }

  function selectSchool(id) {
    schoolId = id;
    view = "calendar";
    selectedDate = null;
    $("month").value = range.months.at(-1);
    selected.clear();
    paint();
    $("school-title").focus();
  }

  function paintSchools(schools) {
    const container = $("schools");
    const term = C.normalize($("search").value);
    let shown = 0;
    container.replaceChildren();
    for (const school of schools) {
      if (term && !C.normalize(school.name + " " + school.id).includes(term)) continue;
      shown++;
      const {outcome, last, pending} = summary(school.id);
      const button = element("button",null,"school-card");
      button.type = "button";
      if (outcome?.error) button.classList.add("has-error");
      if (pending.length) button.classList.add("has-pending");
      const count = outcome?.error ? "Consulta com falha" : !last || (fitRun() && !outcome)
        ? "A consultar" : pending.length ? pending.length + (pending.length === 1 ? " turno para ajuste" : " turnos para ajuste") : "Sem turnos para ajuste";
      button.append(element("strong",school.name),element("span",count,"card-summary"));
      button.onclick = () => selectSchool(school.id);
      const li = element("li");
      li.append(button);
      container.append(li);
    }
    $("roster-count").textContent = schools.length
      ? (term ? shown + " de " : "") + schools.length + (schools.length === 1 ? " escola" : " escolas")
      : "";
    $("roster-empty").hidden = Boolean(shown);
    $("roster-empty").textContent = schools.length ? "Nenhuma escola corresponde à busca."
      : model.run?.complete ? "Nenhuma escola atribuída nesta consulta."
      : "As escolas aparecem aqui assim que a consulta começa.";
  }

  function dataTable(labels) {
    const wrapper = element("div",null,"scroll");
    const table = element("table");
    const header = table.createTHead().insertRow();
    for (const label of labels) {
      const cell = element("th",label);
      cell.scope = "col";
      header.append(cell);
    }
    const body = table.createTBody();
    wrapper.append(table);
    $("results").append(wrapper);
    return body;
  }

  function setPendingActions(info) {
    const rows = info.pending.filter(item => selected.has(A.entryKey(item)));
    const report = info.record?.report;
    $("charge").disabled = !report?.pending.length;
    $("sql").disabled = !report?.pending.length || report.pending.some(item => !item.date.startsWith("2026-"));
    $("share").disabled = !shareMonths(info.record).length;
    $("record").hidden = view !== "pending";
    $("record").disabled = !rows.some(item => !item.releasedAt) || running;
  }

  function showDaily(info) {
    const report = info.record?.report;
    if (!report) {
      $("results").append(element("p","O relatório diário é salvo após a leitura do calendário desta escola."));
      return;
    }
    $("results").append(element("p","Relatório salvo em " + timestamp(report.generatedAt) + " · "
      + A.formatDate(report.from) + " a " + A.formatDate(report.to)));
    if (report.missing?.length) $("results").append(element("p","Meses sem leitura: " + report.missing.map(formatMonth).join(", ") + ".","note"));
    if (!report.pending.length) {
      $("results").append(element("p","Nenhuma pendência reconhecida nas datas verificadas."));
      return;
    }
    const canGenerateSql = report.pending.every(item => item.date.startsWith("2026-"));
    if (!canGenerateSql) {
      $("results").append(element("p","O modelo de SQL fornecido cobre 2026. Este relatório inclui outros anos.","note"));
    }
    const body = dataTable(["Data","Turno","Indicador","Ajuste"]);
    for (const item of report.pending) {
      const tr = body.insertRow();
      const release = info.record.releases?.[A.entryKey(item)];
      tr.insertCell().textContent = A.formatDate(item.date);
      tr.insertCell().textContent = C.turns[item.turn];
      tr.insertCell().append(element("span",A.statuses[item.status],"state " + item.status));
      tr.insertCell().textContent = release ? "Liberado em " + timestamp(release)
        : canGenerateSql ? "SQL gerado" : "SQL indisponível";
    }
  }

  function showPending(info) {
    if (!info.pending.length) {
      $("results").append(element("p", info.outcome?.error || !info.last || (fitRun() && !info.outcome)
        ? "Nenhuma leitura disponível para esta consulta." : "Nenhuma pendência reconhecida nas datas verificadas."));
      return;
    }
    const batch = element("button","Selecionar todas as pendências");
    batch.type = "button";
    const allSelected = () => info.pending.every(item => selected.has(A.entryKey(item)));
    const refreshBatch = () => { batch.textContent = allSelected() ? "Limpar seleção" : "Selecionar todas as pendências"; };
    batch.onclick = () => {
      selected = allSelected() ? new Set() : new Set(info.pending.map(A.entryKey));
      paint();
    };
    refreshBatch();
    $("results").append(batch);
    const table = dataTable(["Selecionar","Data","Turno","Indicador","Liberação"]);
    for (const item of info.pending) {
      const tr = table.insertRow();
      const checkbox = element("input");
      const key = A.entryKey(item);
      checkbox.type = "checkbox";
      checkbox.checked = selected.has(key);
      checkbox.setAttribute("aria-label", A.formatDate(item.date) + " " + C.turns[item.turn]);
      checkbox.onchange = () => {
        if (checkbox.checked) selected.add(key);
        else selected.delete(key);
        refreshBatch();
        setPendingActions(info);
      };
      tr.insertCell().append(checkbox);
      tr.insertCell().textContent = A.formatDate(item.date);
      tr.insertCell().textContent = C.turns[item.turn];
      tr.insertCell().append(element("span",A.statuses[item.status],"state " + item.status));
      tr.insertCell().textContent = item.releasedAt ? timestamp(item.releasedAt) : "—";
    }
  }

  function showCalendar(info) {
    const month = $("month").value;
    const turnCodes = Object.keys(C.turns);
    $("month-heading").textContent = formatMonth(month);
    $("month-prev").disabled = month === range.months[0];
    $("month-next").disabled = month === range.months.at(-1);
    const body = dataTable(["Dom","Seg","Ter","Qua","Qui","Sex","Sáb"]);
    body.parentElement.classList.add("month-grid");
    body.parentElement.setAttribute("aria-label","Calendário de " + formatMonth(month));
    const index = new Map(info.items.map(item => [A.entryKey(item),item]));
    const legend = element("ul",null,"calendar-key");
    for (const status of ["red","bell","amber","ok","gray","released"]) {
      legend.append(element("li",A.statuses[status] || "Liberado para ajuste","state " + status));
    }
    $("results").append(legend);
    $("results").append(element("p",turnCodes.map(turn => turn + " " + C.turns[turn]).join(" · "),"note"));
    const detail = element("section",null,"day-detail");
    detail.setAttribute("aria-live","polite");
    $("results").append(detail);
    const dates = A.monthGrid(month);
    const firstRelevant = info.items.find(item => item.date.startsWith(month) && (A.pending(item.status) || item.releasedAt));
    if (!selectedDate || !dates.includes(selectedDate) || selectedDate < range.from || selectedDate > range.to) {
      selectedDate = firstRelevant?.date || dates.find(date => date && date >= range.from && date <= range.to);
    }
    function describe(date) {
      const list = element("ul");
      for (const turn of turnCodes) {
        const item = index.get(A.entryKey({date,turn}));
        const li = element("li");
        li.append(element("strong",C.turns[turn]),element("span",A.statuses[item?.status] || "Sem leitura"));
        if (item && !item.current) li.append(element("span","Observação anterior","note"));
        if (item?.resolvedAt) li.append(element("span","Regularizado em " + timestamp(item.resolvedAt),"note"));
        else if (item?.current && item.previousStatus) li.append(element("span","Mudou em " + timestamp(item.changedAt),"note"));
        if (item?.releasedAt) li.append(element("span","Liberado em " + timestamp(item.releasedAt),"note"));
        list.append(li);
      }
      detail.replaceChildren(element("h3",A.formatDate(date)),list);
    }
    let row;
    let active;
    for (const [i,date] of dates.entries()) {
      if (i % 7 === 0) row = body.insertRow();
      const cell = row.insertCell();
      if (!date) {
        cell.className = "padding";
        continue;
      }
      const number = String(Number(date.slice(-2)));
      if (date < range.from || date > range.to) {
        cell.className = "outside";
        cell.textContent = number;
        continue;
      }
      const button = element("button",null,"calendar-day");
      button.type = "button";
      button.setAttribute("aria-label",A.formatDate(date) + " · ver turnos");
      button.setAttribute("aria-pressed",String(date === selectedDate));
      if (date === selectedDate) active = button;
      const time = element("time",number);
      time.dateTime = date;
      const markers = element("span",null,"turn-markers");
      for (const turn of turnCodes) {
        const item = index.get(A.entryKey({date,turn}));
        const chip = element("span",turn,"turn-chip " + (item?.status || (item?.releasedAt ? "gray" : "none")));
        if (item?.releasedAt) chip.classList.add("released");
        if (item && !item.current) chip.classList.add("stale");
        if (item) chip.title = C.turns[turn] + " · " + (A.statuses[item.status] || "Sem leitura") + (item.releasedAt ? " · Liberado para ajuste" : "");
        markers.append(chip);
      }
      button.append(time,markers);
      button.onclick = () => {
        active?.setAttribute("aria-pressed","false");
        button.setAttribute("aria-pressed","true");
        active = button;
        selectedDate = date;
        describe(date);
      };
      cell.append(button);
    }
    if (selectedDate) describe(selectedDate);
  }

  function showReleases(info) {
    const rows = info.items.filter(item => item.releasedAt);
    if (!rows.length) {
      $("results").append(element("p","Nenhuma liberação registrada neste período."));
      return;
    }
    const body = dataTable(["Data","Turno","Liberação registrada","Frequência"]);
    for (const item of rows) {
      const tr = body.insertRow();
      for (const value of [A.formatDate(item.date),C.turns[item.turn],timestamp(item.releasedAt),
        (A.statuses[item.status] || "Sem leitura") + (item.current ? "" : " (observação anterior)")]) tr.insertCell().textContent = value;
    }
  }

  function paint() {
    const schools = listSchools();
    $("download").disabled = !schools.length;
    $("justifications").disabled = running;
    const school = schools.find(item => item.id === schoolId);
    document.querySelector("main").classList.toggle("is-school",Boolean(school));
    $("roster").hidden = Boolean(school);
    $("school-pane").hidden = !school;
    if (!school) {
      schoolId = null;
      paintSchools(schools);
      return;
    }
    $("school-title").textContent = school.name;
    const info = summary(school.id);
    $("school-note").textContent = schoolNote(info);
    for (const tab of ["daily","pending","calendar","releases"]) $(tab).setAttribute("aria-pressed",String(view === tab));
    $("month-wrap").hidden = view !== "calendar";
    $("results").replaceChildren();
    if (view === "daily") showDaily(info);
    if (view === "pending") showPending(info);
    if (view === "calendar") showCalendar(info);
    if (view === "releases") showReleases(info);
    setPendingActions(info);
  }

  function setPeriod(next) {
    range = next;
    $("from").value = next.from;
    $("to").value = next.to;
    const old = $("month").value;
    $("month").replaceChildren(...next.months.map(month => new Option(formatMonth(month), month)));
    $("month").value = next.months.includes(old) ? old : next.months.at(-1);
    selectedDate = null;
    selected.clear();
  }

  async function send(tab, type, details = {}) {
    const result = await chrome.tabs.sendMessage(tab, {type:"MONITORA_ATTENDANCE_" + type,...details});
    if (result?.error) throw new Error(result.error);
    return result;
  }

  async function inventory() {
    if (!source) source = (await chrome.runtime.sendMessage({type:"MFS_FIND_MONITORA"}))?.id;
    if (!source) throw new Error("Abra a página inicial do Monitora em outra aba e tente novamente.");
    let data;
    try {
      data = await send(source,"INVENTORY");
    } catch {
      const live = await chrome.runtime.sendMessage({type:"MFS_FIND_MONITORA"}).catch(() => null);
      if (!live?.id) throw new Error("Recarregue a página inicial do Monitora e tente novamente.");
      source = live.id;
      data = await send(source,"INVENTORY").catch(() => null);
    }
    if (!data?.home || (!data.schools.length && !data.complete)) throw new Error("Abra a página inicial do Monitora com a lista de escolas visível.");
    if (!data.schools.length) {
      await delay(750);
      const confirmed = await send(source,"INVENTORY");
      if (!confirmed?.home || (!confirmed.schools.length && !confirmed.complete)) {
        throw new Error("A lista de escolas ainda está carregando. Aguarde e consulte novamente.");
      }
      return confirmed;
    }
    return data;
  }

  async function waitForCalendar(workerId, school, interval) {
    const start = Date.now();
    let lastSignature;
    let lastSnapshot;
    let opened = false;
    while (!cancelled && Date.now() - start < 13000) {
      await delay(420);
      let snapshot;
      try {
        snapshot = await send(workerId,"CALENDAR",{id:school.id,from:interval.from,to:interval.to});
      } catch {
        continue;
      }
      if (snapshot?.wrongSchool || !snapshot) continue;
      if (snapshot.calendarFound) {
        const signature = JSON.stringify(snapshot);
        if (snapshot.months.length && signature === lastSignature) return snapshot;
        lastSignature = signature;
        lastSnapshot = snapshot;
      } else if (!opened && Date.now() - start >= 900) {
        opened = (await send(workerId,"OPEN_CALENDAR",{id:school.id}).catch(() => null))?.opened || false;
      }
    }
    if (lastSnapshot) return lastSnapshot;
    throw new Error("O calendário letivo não apareceu na página da escola.");
  }

  async function readSchool(school, interval) {
    const result = await send(source,"OPEN_SCHOOL",{id:school.id});
    if (!result?.opened) throw new Error("O link desta escola não foi encontrado na página inicial.");
    return waitForCalendar(source,school,interval);
  }

  async function waitForHome(timeout) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const state = await send(source,"INVENTORY").catch(() => null);
      if (state?.home && state.schools.length) return true;
      await delay(350);
    }
    return false;
  }

  async function returnHome(school, homeUrl) {
    const state = await send(source,"BACK",{id:school.id});
    if (state?.home && await waitForHome(4000)) return;
    if (!state?.school) throw new Error("A aba do Monitora mudou. A consulta parou antes da próxima escola.");
    if (state.clicked && await waitForHome(4000)) return;
    const position = await send(source,"INVENTORY").catch(() => null);
    if (!position?.home && position?.onSchool === school.id) await chrome.tabs.update(source,{url:homeUrl});
    if (await waitForHome(5000)) return;
    throw new Error("A página inicial não voltou a carregar. A consulta parou antes da próxima escola.");
  }

  function setRunning(value) {
    running = value;
    for (const id of ["from","to","start"]) $(id).disabled = value;
    $("stop").hidden = !value;
  }

  $("filters").onsubmit = async event => {
    event.preventDefault();
    if (running) return;
    try {
      setPeriod(A.period($("from").value,$("to").value));
      cancelled = false;
      setRunning(true);
      await withAttendanceLock(async () => {
        model = await load();
        const data = await inventory();
        if (cancelled) return;
        const schools = A.schoolQueue(data.schools);
        const complete = data.complete === true && data.count === schools.length;
        const roster = A.reconcileRoster(model.roster || [...Object.values(model.schools),...(model.run?.schools || [])],schools,complete);
        const run = {range,schools, expected:data.count,complete, added:roster.added.length,removed:roster.removed.length,outcomes:{}};
        await persist({...model,roster:roster.schools,run});
        paint();
        if (cancelled) return;
        await A.scanSchools(schools,{
          cancelled:() => cancelled,
          read:async (school,index) => {
            say("Consultando " + (index + 1) + " de " + schools.length + " · " + school.name);
            return readSchool(school,range);
          },
          save:async (school,result) => {
            const schoolRecords = {...model.schools};
            const missing = range.months.filter(month => !result.months?.includes(month));
            let error = result.error;
            if (!error && missing.length === range.months.length) error = "O calendário aberto não contém os meses do período escolhido.";
            if (!error) {
              const time = new Date().toISOString();
              const record = A.mergeScan(schoolRecords[school.id],school,result.rows,time,range);
              record.report = A.dailyReport(record,range,time,missing);
              schoolRecords[school.id] = record;
            }
            const outcome = error ? {error} : {missing};
            await persist({...model,schools:schoolRecords,run:{...model.run,outcomes:{...model.run.outcomes,[school.id]:outcome}}});
            paint();
          },
          back:school => returnHome(school,data.url)
        });
        showRun();
      });
    } catch (error) {
      actionError(error);
    } finally {
      setRunning(false);
      paint();
    }
  };

  function showRun() {
    const run = fitRun();
    if (!run) return;
    const outcomes = Object.values(run.outcomes);
    const errors = outcomes.filter(outcome => outcome.error).length;
    const partial = outcomes.filter(outcome => outcome.missing?.length).length;
    const parts = [outcomes.length + " de " + run.schools.length + (run.schools.length === 1 ? " escola processada." : " escolas processadas.")];
    if (outcomes.length < run.schools.length) parts.push("Consulta interrompida.");
    if (errors) parts.push(errors + " com falha.");
    if (partial) parts.push(partial + " com meses sem leitura.");
    if (run.added) parts.push(run.added === 1 ? "1 escola incluída na lista." : run.added + " escolas incluídas na lista.");
    if (run.removed) parts.push(run.removed === 1 ? "1 escola retirada da lista ativa." : run.removed + " escolas retiradas da lista ativa.");
    if (run.complete === false) parts.push("Lista parcial. As atribuições anteriores foram preservadas.");
    if (run.expected != null && run.expected !== run.schools.length) parts.push("O painel exibe " + run.expected + " escola(s) no total. Confira filtros ou outras páginas.");
    say(parts.join(" "));
  }

  function reportSchool(school) {
    const info = summary(school.id);
    const lines = [school.name + " (Monitora " + school.id + ")",schoolNote(info)];
    if (info.pending.length) {
      lines.push(...info.pending.map(item => A.formatDate(item.date) + " · " + C.turns[item.turn] + " · " + A.statuses[item.status]));
    } else if (info.last && !info.outcome?.error && (!fitRun() || info.outcome)) {
      lines.push("Nenhuma pendência reconhecida nas datas verificadas.");
    }
    const resolved = info.items.filter(item => item.resolvedAt);
    const releases = info.items.filter(item => item.releasedAt);
    if (resolved.length) lines.push(...resolved.map(item => A.formatDate(item.date) + " · " + C.turns[item.turn] + " · Regularizado em " + timestamp(item.resolvedAt)));
    if (releases.length) lines.push(...releases.map(item => A.formatDate(item.date) + " · " + C.turns[item.turn] + " · Liberação registrada em " + timestamp(item.releasedAt)));
    return lines.join("\n");
  }

  const heading = () => "Frequência de " + A.formatDate(range.from) + " a " + A.formatDate(range.to);
  function output(title, text, note = "", record = null, format = "text") {
    releaseRequest = record;
    $("output-title").textContent = title;
    $("output-note").textContent = note;
    $("output-note").hidden = !note;
    $("output-text").value = text;
    $("output-text").classList.toggle("code",format === "sql");
    $("output-status").textContent = "";
    $("apply").hidden = !record;
    $("copy").hidden = Boolean(record);
    $("output").showModal();
  }

  function prepared() {
    const school = listSchools().find(item => item.id === schoolId);
    const rows = summary(schoolId).pending.filter(item => selected.has(A.entryKey(item)));
    return {school,rows};
  }

  $("copy-school").onclick = () => {
    const {school} = prepared();
    const report = summary(school.id).record?.report;
    if (view === "daily" && report) {
      const title = "Frequência de " + A.formatDate(report.from) + " a " + A.formatDate(report.to);
      const rows = report.pending.map(item => A.formatDate(item.date) + " · " + C.turns[item.turn] + " · " + A.statuses[item.status]);
      const coverage = report.missing.length ? "\nMeses sem leitura: " + report.missing.map(formatMonth).join(", ") : "";
      output("Relatório da escola",[title,school.name,"Salvo em " + timestamp(report.generatedAt) + coverage,
        rows.length ? rows.join("\n") : "Nenhuma pendência reconhecida nas datas verificadas."].join("\n\n"));
      return;
    }
    output("Relatório da escola",heading() + "\n\n" + reportSchool(school));
  };
  $("charge").onclick = () => {
    try {
      const {school} = prepared();
      output("Cobrança para WhatsApp",A.reportCharge(school,summary(school.id).record.report));
    } catch (error) { actionError(error); }
  };
  $("sql").onclick = () => {
    try {
      output("SQL de ajuste",A.reportSQL(summary(schoolId).record.report),"",null,"sql");
    } catch (error) { actionError(error); }
  };
  $("justifications").onclick = async () => {
    try {
      const {school} = prepared();
      const result = await chrome.runtime.sendMessage({type:"MFS_OPEN_JUSTIFICATIONS",url:school.url});
      if (result?.error) throw new Error(result.error);
    } catch (error) { actionError(error); }
  };
  function renderImage() {
    const choice = $("image-choice").value;
    const {school,months} = imageRequest;
    const shown = choice ? months.filter(entry => entry.month === choice) : months;
    globalThis.MonitoraCalendarImage.render($("image-canvas"),school,shown);
    $("image-status").textContent = "";
  }
  function shareMonths(record) {
    if (!record) return [];
    const report = record.report || {from:range.from,to:range.to,pending:[]};
    return A.imageMonths(report,record.releases,A.calendar(record,report));
  }
  $("share").onclick = () => {
    try {
      const {school} = prepared();
      const record = summary(school.id).record;
      const months = shareMonths(record);
      if (!months.length) throw new Error("Não há registros de frequência para incluir na imagem.");
      imageRequest = {school,months};
      const options = months.map(({month}) => new Option(formatMonth(month),month));
      if (months.length > 1) options.unshift(new Option("Todos os meses",""));
      $("image-choice").replaceChildren(...options);
      $("image-choice").disabled = months.length === 1;
      renderImage();
      $("image-dialog").showModal();
    } catch (error) { actionError(error); }
  };
  $("image-choice").onchange = renderImage;
  $("image-download").onclick = () => {
    const suffix = $("image-choice").value || "meses-do-relatorio";
    const name = C.normalize(imageRequest.school.name).replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,70);
    $("image-canvas").toBlob(blob => {
      if (!blob) {
        $("image-status").textContent = "Não foi possível gerar a imagem.";
        return;
      }
      download(blob,"frequencia-" + (name || imageRequest.school.id) + "-" + suffix + ".png");
      $("image-status").textContent = "PNG preparado para download.";
    },"image/png");
  };
  $("record").onclick = () => {
    const {school,rows} = prepared();
    const outstanding = rows.filter(item => !item.releasedAt);
    if (!outstanding.length) return;
    output("Registrar liberação aplicada",[
      school.name,...outstanding.map(item => A.formatDate(item.date) + " · " + C.turns[item.turn])
    ].join("\n"),"Confirme somente após a liberação no sistema. Este registro fica na extensão.",{id:school.id,rows:outstanding});
  };
  $("apply").onclick = async () => {
    if (!releaseRequest) return;
    const request = releaseRequest;
    $("apply").disabled = true;
    try {
      await withAttendanceLock(async () => {
        const current = await load();
        const record = current.schools[request.id];
        if (!record) throw new Error("A escola não está mais no relatório.");
        const updated = A.recordRelease(record,request.rows,new Date().toISOString());
        await persist({...current,schools:{...current.schools,[request.id]:updated}});
        $("output").close();
        say("Liberação registrada para " + request.rows.length + " combinação(ões) de data e turno.");
        paint();
      });
    } catch (error) {
      $("output-status").textContent = error.message;
    } finally { $("apply").disabled = false; }
  };
  $("copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("output-text").value);
      $("output-status").textContent = "Texto copiado.";
    } catch {
      $("output-text").select();
      $("output-status").textContent = "Texto selecionado. Pressione Ctrl+C para copiar.";
    }
  };
  function download(blob,name) {
    const url = URL.createObjectURL(blob);
    const link = element("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),5000);
  }
  $("download").onclick = () => {
    const text = [heading(),$("status").textContent,...listSchools().map(reportSchool)].join("\n\n");
    download(new Blob(["\ufeff",text],{type:"text/plain;charset=utf-8"}),
      "monitora-frequencia-" + range.from + "-a-" + range.to + ".txt");
  };
  $("stop").onclick = () => { cancelled = true; say("Interrompendo a consulta."); };
  $("search").oninput = () => paintSchools(listSchools());
  $("back-schools").onclick = () => {
    schoolId = null;
    paint();
    $("search").focus();
  };
  $("month").onchange = () => { selectedDate = null; paint(); };
  for (const [button,direction] of [["month-prev",-1],["month-next",1]]) {
    $(button).onclick = () => {
      const picker = $("month");
      picker.selectedIndex += direction;
      picker.onchange();
    };
  }
  for (const tab of ["daily","pending","calendar","releases"]) $(tab).onclick = () => { view = tab; paint(); };
  for (const field of ["from","to"]) $(field).onchange = () => {
    try {
      setPeriod(A.period($("from").value,$("to").value));
      say("Período selecionado. Clique em Consultar escolas para atualizar.");
      paint();
    } catch (error) { actionError(error); }
  };
  setPeriod(range);
  load().then(data => {
    model = data;
    if (model.run) setPeriod(A.period(model.run.range.from,model.run.range.to));
    paint();
    showRun();
  }).catch(actionError);
  chrome.storage.onChanged?.addListener((changes,area) => {
    if (area !== "local" || !changes[storageKey] || running) return;
    model = changes[storageKey].newValue || {schools:{},run:null};
    paint();
    showRun();
  });
})();
