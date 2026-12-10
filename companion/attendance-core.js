(() => {
  const C = globalThis.MonitoraCore || require("./core.js");
  const origin = "https://monitora.mobieduca.me";
  const statuses = Object.freeze({
    red:"Frequência pendente", bell:"Falta de frequência justificada pelo técnico",
    amber:"Frequência justificada pela escola", ok:"Frequência registrada", gray:"Dia não letivo"
  });
  const pending = status => status === "red" || status === "bell";
  const formatDate = date => date.split("-").reverse().join("/");
  const entryKey = ({date, turn}) => date + "|" + turn;
  const schoolOrder = new Intl.Collator("pt-BR",{numeric:true,sensitivity:"base"});
  const chargeHour = new Intl.DateTimeFormat("pt-BR",{
    timeZone:"America/Sao_Paulo",hour:"2-digit",hourCycle:"h23"
  });

  function schoolId(value) {
    try {
      const url = new URL(value, origin);
      if (url.origin !== origin) return null;
      return (url.hash.slice(1) || url.pathname).match(/^\/escola\/(\d+)(?=\/|[?#]|$)/)?.[1] || null;
    } catch {
      return null;
    }
  }

  function period(from, to) {
    from = C.parseDate(from);
    to = C.parseDate(to);
    if (from > to) throw new Error("A data inicial deve ser igual ou anterior à final.");
    const cursor = new Date(from.slice(0, 7) + "-01T00:00:00Z");
    const months = [];
    while (cursor.toISOString().slice(0, 7) <= to.slice(0, 7)) {
      months.push(cursor.toISOString().slice(0, 7));
      if (months.length > 12) throw new Error("Consulte até 12 meses por vez.");
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
    return {from, to, months};
  }

  function schoolQueue(schools) {
    const unique = new Map();
    for (const school of schools) {
      if (school.id === schoolId(school.url) && !unique.has(school.id)) unique.set(school.id,school);
    }
    return [...unique.values()].sort((a,b) => schoolOrder.compare(a.name,b.name) || schoolOrder.compare(a.id,b.id));
  }

  function reconcileRoster(previous, incoming, authoritative) {
    const before = new Map(schoolQueue(previous).map(school => [school.id,school]));
    const current = schoolQueue(incoming);
    const next = authoritative ? new Map() : new Map(before);
    for (const school of current) next.set(school.id,school);
    return {
      schools:schoolQueue([...next.values()]),
      added:current.filter(school => !before.has(school.id)).map(school => school.id),
      removed:[...before.keys()].filter(id => !next.has(id))
    };
  }

  function days(range) {
    const dates = [];
    const cursor = new Date(range.from + "T00:00:00Z");
    while (cursor.toISOString().slice(0, 10) <= range.to) {
      dates.push(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return dates;
  }

  function monthGrid(month) {
    const first = new Date(month + "-01T00:00:00Z");
    const last = new Date(first);
    last.setUTCMonth(last.getUTCMonth() + 1,0);
    const padding = Array(first.getUTCDay()).fill(null);
    const values = padding.concat(days({from:month + "-01",to:last.toISOString().slice(0,10)}));
    while (values.length % 7) values.push(null);
    return values;
  }

  function markerStatus(colors, bell) {
    const matches = new Set();
    for (const color of colors) {
      const rgb = /^rgba?\(([\d.,%\s/]+)\)$/.exec(color);
      if (!rgb || rgb[1].includes("%")) continue;
      const [r, g, b, alpha = 1] = rgb[1].trim().split(/[,/\s]+/).map(Number);
      if (alpha < 0.4) continue;
      if (r >= 160 && g >= 135 && r - g <= 105 && g - b >= 65) matches.add(bell ? "bell" : "amber");
      else if (r >= 150 && r - g >= 60 && r - b >= 60 && g <= 145) matches.add("red");
      else if (g >= 100 && g - r >= 35 && g - b >= 8) matches.add("ok");
      else if (Math.min(r,g,b) >= 55 && Math.max(r,g,b) <= 165 && Math.max(r,g,b) - Math.min(r,g,b) <= 26) matches.add("gray");
    }
    return matches.size === 1 ? [...matches][0] : "unknown";
  }

  function mergeScan(previous, school, rows, time, range) {
    const entries = {...previous?.entries};
    const observations = new Map();
    for (const row of rows) {
      if (row.date < range.from || row.date > range.to) continue;
      const key = entryKey(row);
      const other = observations.get(key);
      observations.set(key, other && other.status !== row.status ? {...row,status:"unknown"} : row);
    }
    let unknown = 0;
    for (const [key, {status}] of observations) {
      if (!Object.hasOwn(statuses, status)) {
        unknown++;
        continue;
      }
      const before = entries[key];
      const item = {...before, status, seenAt:time};
      if (status !== before?.status) {
        item.changedAt = time;
        item.previousStatus = before?.status;
      }
      if (pending(status)) {
        if (!before?.pendingSince || before.resolvedAt) item.pendingSince = time;
        delete item.resolvedAt;
      } else if (status === "ok" && before?.pendingSince && !before.resolvedAt) {
        item.resolvedAt = time;
      }
      entries[key] = item;
    }
    return {...school, entries, releases:{...previous?.releases}, lastScan:{time, from:range.from,to:range.to, unknown}};
  }

  function calendar(record, range) {
    const turns = Object.keys(C.turns);
    const keys = new Set([...Object.keys(record.entries || {}),...Object.keys(record.releases || {})]);
    return [...keys].map(key => {
      const [date, turn] = key.split("|");
      const item = record.entries?.[key];
      return {
        date, turn, ...item, releasedAt:record.releases?.[key],
        current: Boolean(item && item.seenAt === record.lastScan?.time)
      };
    }).filter(({date}) => date >= range.from && date <= range.to)
      .sort((a,b) => a.date.localeCompare(b.date) || turns.indexOf(a.turn) - turns.indexOf(b.turn));
  }

  function selectedRows(selected) {
    const rows = new Map();
    for (const item of selected) {
      const date = C.parseDate(item.date);
      const turn = C.parseTurn(item.turn);
      rows.set(entryKey({date, turn}), {...item, date, turn});
    }
    if (!rows.size) throw new Error("Selecione datas e turnos primeiro.");
    const order = Object.keys(C.turns);
    return [...rows.values()].sort((a,b) => a.date.localeCompare(b.date) || order.indexOf(a.turn) - order.indexOf(b.turn));
  }

  function chargeGreeting(now = new Date()) {
    const hour = Number(chargeHour.format(now));
    if (hour >= 5 && hour < 12) return "Bom dia";
    if (hour >= 12 && hour < 18) return "Boa tarde";
    return "Boa noite";
  }

  function chargeReleaseRequest(rows, releases) {
    return rows.some(row => !row.releasedAt && !releases?.[entryKey(row)])
      ? "Por favor, ligue o AnyDesk do computador da escola para que eu possa liberar para ajuste os dias que ainda estão sem liberação."
      : "";
  }

  function charge(school, selected, now) {
    const rows = selectedRows(selected);
    const dates = new Map();
    for (const item of rows) {
      if (!dates.has(item.date)) dates.set(item.date,[]);
      dates.get(item.date).push(C.turns[item.turn]);
    }
    const request = chargeReleaseRequest(rows,school.releases);
    return [
      chargeGreeting(now) + ", equipe da escola " + school.name + "!",
      "",
      "Pedimos a conferência e a regularização dos registros de frequência abaixo no Mobieduca:",
      ...[...dates].map(([date,turns]) => "• " + formatDate(date) + " — " + turns.join(", ")),
      ...(request ? ["",request] : []),
      "",
      "Ficamos à disposição."
    ].join("\n");
  }

  function adjustmentSQL(selected) {
    const rows = selectedRows(selected);
    if (rows.some(row => !row.date.startsWith("2026-"))) {
      throw new Error("O HTML de referência informa apenas o banco MobiEduca2026.");
    }
    return rows.map(({date,turn}) => "INSERT INTO [MobiEduca2026].[dbo].[esAjuste] (data, turno) VALUES ('" + date + "', '" + turn + "');").join("\n");
  }

  function dailyReport(record, range, generatedAt, missing) {
    const rows = calendar(record,range).filter(item => item.current && pending(item.status))
      .map(({date, turn, status}) => ({date,turn,status}));
    return {from:range.from,to:range.to,generatedAt,missing,pending:rows};
  }

  const reportCharge = (school, report, now) => charge(school,report.pending,now);
  const reportSQL = report => adjustmentSQL(report.pending);

  function imageMonths(report, releases = {}, observations = []) {
    const dates = new Map();
    function day(date) {
      if (!dates.has(date)) dates.set(date,{pending:[],released:[]});
      return dates.get(date);
    }
    const order = Object.keys(C.turns);
    for (const [key,when] of Object.entries(releases)) {
      const [date,turn] = key.split("|");
      if (when && date >= report.from && date <= report.to && order.includes(turn)) day(date).released.push(turn);
    }
    for (const row of report.pending) {
      const item = day(row.date);
      if (!item.released.includes(row.turn) && !item.pending.includes(row.turn)) item.pending.push(row.turn);
    }
    for (const row of observations) {
      if (!report.generatedAt || !row.current || row.seenAt !== report.generatedAt || row.status !== "ok"
          || row.date < report.from || row.date > report.to || !order.includes(row.turn)) continue;
      const item = day(row.date);
      if (item.pending.includes(row.turn)) continue;
      const ok = item.ok ||= [];
      if (!ok.includes(row.turn)) ok.push(row.turn);
    }
    const months = new Map();
    for (const [date,item] of [...dates].sort(([left],[right]) => left.localeCompare(right))) {
      const month = date.slice(0,7);
      if (!months.has(month)) months.set(month,{month,days:{}});
      for (const list of [item.pending,item.released,item.ok || []]) list.sort((a,b) => order.indexOf(a) - order.indexOf(b));
      months.get(month).days[date] = item;
    }
    return [...months.values()];
  }

  function imageMonthsWithPending(months, report) {
    const pendingMonths = new Set((report?.pending || [])
      .filter(row => pending(row.status))
      .map(row => row.date.slice(0,7)));
    return months.filter(({month}) => pendingMonths.has(month));
  }

  function recordRelease(record, selected, time) {
    const releases = {...record.releases};
    for (const row of selectedRows(selected)) {
      const key = entryKey(row);
      const item = record.entries[key];
      if (!item || item.seenAt !== record.lastScan?.time || !pending(item.status)) {
        throw new Error("A pendência mudou desde a seleção. Atualize o relatório antes de registrar.");
      }
      releases[key] ||= time;
    }
    return {...record, releases};
  }

  const schoolReadComplete = outcome => Boolean(outcome && !outcome.error && !outcome.missing?.length);
  const syncExclusions = model => new Set(Array.isArray(model?.syncExcluded) ? model.syncExcluded : []);

  async function scanSchools(schools, {read, save, back, cancelled}) {
    let count = 0;
    for (const school of schools) {
      if (cancelled()) break;
      try {
        let result;
        try {
          result = await read(school, count);
        } catch (error) {
          result = {error:error.message || String(error)};
        }
        if (cancelled()) break;
        await save(school, result);
        count++;
      } finally {
        await back?.(school);
      }
    }
    return count;
  }

  const api = {origin, statuses, pending, formatDate, entryKey, schoolId, schoolQueue, reconcileRoster, period, days, monthGrid, markerStatus,
    mergeScan, calendar, dailyReport, chargeGreeting, chargeReleaseRequest, reportCharge, reportSQL,
    imageMonths, imageMonthsWithPending, recordRelease, schoolReadComplete, syncExclusions, scanSchools};
  globalThis.MonitoraAttendance = api;
  if (typeof module !== "undefined") module.exports = api;
})();
