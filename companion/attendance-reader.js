(() => {
  const C = globalThis.MonitoraCore;
  const A = globalThis.MonitoraAttendance;
  const shown = node => Boolean(node?.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
  const caption = node => node.textContent?.trim() || node.getAttribute("aria-label")?.trim() || node.getAttribute("title")?.trim() || "";
  const currentSchool = () => A.schoolId(location.href);
  const onHome = () => (location.hash.slice(1) || location.pathname).split("?")[0] === "/";
  const calendarLabel = /^(?:calendario(?: letivo| escolar| de frequencia)?)(?:\s+\d{4})?$/;
  const bellGlyphs = /[\uf0a2\uf0f3\uf1f6\uf1f7🔔]/u;
  const bellWords = /(?:^|[^a-z])(?:bell|sininho|sino|notifications)(?:$|[^a-z])/;

  function hasBell(node) {
    for (const part of [node, ...node.querySelectorAll("i,svg,use,span,[class],[title],[aria-label],[data-icon]")]) {
      const metadata = ["class","title","aria-label","data-icon","href","xlink:href"].map(name => part.getAttribute(name)).join(" ");
      if (bellGlyphs.test(metadata) || bellWords.test(C.normalize(metadata))) return true;
      if (part.matches("i,svg,use,span") && /^(?:bell|notifications|sininho|sino)$/.test(C.normalize(part.textContent))) return true;
      if (part.matches("i,span") && bellGlyphs.test(getComputedStyle(part, "::before").content)) return true;
    }
    return bellGlyphs.test(node.textContent);
  }

  function markerTurn(node) {
    const text = node.textContent.replace(bellGlyphs, "").trim();
    const direct = [...node.childNodes].filter(part => part.nodeType === Node.TEXT_NODE).map(part => part.textContent).join("").trim();
    for (const value of [text, direct, node.getAttribute("data-turno"), node.getAttribute("aria-label")]) {
      if (/^[MTNI]$/.test(value || "")) return value;
      if (/^(manhã|tarde|noite|integral)$/i.test(value || "")) return C.parseTurn(value);
    }
    return null;
  }

  function markerStatus(node, cell, markerCount) {
    let box = node;
    let bell = hasBell(node);
    const colors = [];
    while (box && (box !== cell || markerCount === 1)) {
      // A wrapper can contain the icon paired with this shift, but not icons of other shifts.
      const containsOther = box !== node && [...box.querySelectorAll("a,button,span,div")].some(
        part => part !== node && !part.contains(node) && !node.contains(part) && markerTurn(part)
      );
      if (containsOther) break;
      bell ||= hasBell(box);
      colors.push(getComputedStyle(box).backgroundColor);
      if (box === cell) break;
      box = box.parentElement;
    }
    const backgroundStatus = A.markerStatus(colors, bell);
    if (backgroundStatus !== "unknown") return backgroundStatus;
    const textStatus = A.markerStatus([getComputedStyle(node).color], bell);
    return textStatus === "gray" ? "unknown" : textStatus;
  }

  function monthHeadings() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const result = [];
    let node;
    while ((node = walker.nextNode())) {
      const month = C.parseMonth(node.textContent);
      if (month && shown(node.parentElement)) result.push({node,month});
    }
    return result;
  }

  function calendarSnapshot(range) {
    const headings = monthHeadings();
    const coverage = new Map();
    const rows = [];
    let calendarFound = false;
    for (const table of document.querySelectorAll("table")) {
      if (!shown(table) || table.closest('[aria-busy="true"]')) continue;
      const heading = headings.findLast(({node}) => node.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (!heading) continue;
      const grid = C.buildGrid([...table.rows].map(row => [...row.cells]));
      const headers = new Set(grid.flat().filter(cell => C.dayNumber(cell?.textContent) !== null));
      if (headers.size < 5) continue;
      calendarFound = true;
      const {year, month} = heading.month;
      const monthKey = year + "-" + String(month).padStart(2, "0");
      if (!range.months.includes(monthKey)) continue;
      if (!coverage.has(monthKey)) coverage.set(monthKey,{days:new Set(), populated:false});
      const observed = coverage.get(monthKey);
      for (const header of headers) observed.days.add(C.dayNumber(header.textContent));
      observed.populated ||= /\bDias\s+Letivos:\s*0\b/i.test(table.textContent);
      const visited = new Set(headers);
      grid.forEach((row,r) => row.forEach((cell,c) => {
        if (visited.has(cell)) return;
        visited.add(cell);
        const candidates = [...cell.querySelectorAll("a,button,span,div,[data-turno]")].filter(node => shown(node) && markerTurn(node));
        const markers = candidates.filter(node => !candidates.some(other => other !== node && node.contains(other) && markerTurn(other) === markerTurn(node)));
        if (!markers.length) {
          observed.populated ||= /^[SD\s]+$/.test(cell.textContent.trim());
          return;
        }
        let date;
        try { date = C.dateForCell(grid,r,c,heading.month); } catch { return; }
        observed.populated = true;
        if (date < range.from || date > range.to) return;
        for (const node of markers) rows.push({date,turn:markerTurn(node),status:markerStatus(node,cell,markers.length)});
      }));
    }
    const months = [...coverage].filter(([month,{days,populated}]) => populated
      && A.monthGrid(month).every(date => !date || date < range.from || date > range.to || days.has(Number(date.slice(-2)))))
      .map(([month]) => month);
    return {calendarFound,months,rows};
  }

  function schoolCount() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (C.normalize(node.textContent) !== "escolas" || !shown(node.parentElement)) continue;
      let element = node.parentElement;
      for (let depth = 0; element && depth < 4; depth++, element = element.parentElement) {
        const match = element.textContent.trim().match(/^escolas\s*(\d+)$/i);
        if (match) return Number(match[1]);
      }
    }
    return null;
  }

  function schoolLinks() {
    const links = new Map();
    for (const link of document.querySelectorAll("a[href]")) {
      if (!shown(link)) continue;
      const id = A.schoolId(link.href);
      const name = caption(link).replace(/\s+/g, " ");
      if (!id || !name || /^(calend[aá]rio|registrar|frequ[eê]ncia|detalhes|ver escola)/i.test(name)) continue;
      if (!links.has(id)) links.set(id, {link,school:{id,name,url:link.href}});
    }
    return links;
  }

  function inventory() {
    const home = onHome();
    const links = home ? schoolLinks() : new Map();
    const count = home ? schoolCount() : null;
    const search = home && [...document.querySelectorAll("input[placeholder]")].find(node => shown(node)
      && /^buscar escola/.test(C.normalize(node.placeholder)));
    const gre = home && [...document.querySelectorAll("select")].find(node => shown(node)
      && [...node.options].some(option => /^todas as gre/.test(C.normalize(option.textContent))));
    const complete = Boolean(search && gre && !search.value.trim()
      && /^todas as gre/.test(C.normalize(gre.selectedOptions[0]?.textContent))
      && count === links.size);
    return {
      home, url:location.href, onSchool:currentSchool(),
      count, complete,
      schools:[...links.values()].map(item => item.school)
    };
  }

  function openSchool(id) {
    if (!onHome()) return {opened:false,home:false};
    const target = schoolLinks().get(id);
    target?.link.click();
    return {opened:Boolean(target),home:true};
  }

  function backToList(id) {
    if (onHome()) return {home:true};
    if (currentSchool() !== id) return {wrongPage:true};
    const anchors = [...document.querySelectorAll("a[href],button")].filter(node => shown(node)
      && C.normalize(caption(node).replace(/[\uf000-\uf8ff]/g,"")) === "voltar");
    const control = anchors.find(node => /^javascript:\s*history\.back\(\);?$/i.test(node.getAttribute("href") || ""))
      || (anchors.length === 1 ? anchors[0] : null);
    control?.click();
    return {clicked:Boolean(control),school:true};
  }

  function openCalendar(school) {
    if (currentSchool() !== school) return false;
    const controls = [...document.querySelectorAll("a[href],button,[role=tab]")].filter(node => shown(node)
      && !node.disabled && calendarLabel.test(C.normalize(caption(node)))
      && (!node.matches("a[href]") || node.getAttribute("href") === "#" || A.schoolId(node.href) === school));
    if (controls.length !== 1) return false;
    controls[0].click();
    return true;
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !message.type?.startsWith("MONITORA_ATTENDANCE_")) return;
    try {
      if (message.type === "MONITORA_ATTENDANCE_INVENTORY") reply(inventory());
      if (message.type === "MONITORA_ATTENDANCE_OPEN_SCHOOL") reply(openSchool(message.id));
      if (message.type === "MONITORA_ATTENDANCE_BACK") reply(backToList(message.id));
      if (message.type === "MONITORA_ATTENDANCE_CALENDAR") {
        if (currentSchool() !== message.id) reply({wrongSchool:true});
        else reply(calendarSnapshot(A.period(message.from, message.to)));
      }
      if (message.type === "MONITORA_ATTENDANCE_OPEN_CALENDAR") reply({opened:openCalendar(message.id)});
    } catch (error) {
      reply({error:error.message});
    }
  });
})();
