(() => {
  const normalize = value => String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
  const months = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const turns = Object.freeze({M:"Manhã", T:"Tarde", N:"Noite", I:"Integral"});
  function parseTurn(value) {
    const aliases = {m:"M",manha:"M",matutino:"M",matutina:"M",t:"T",tarde:"T",vespertino:"T",vespertina:"T",n:"N",noite:"N",noturno:"N",noturna:"N",i:"I",integral:"I"};
    const key = aliases[normalize(value)];
    if (!key || !Object.hasOwn(turns,key)) throw new Error(`Turno não reconhecido: ${value}.`);
    return key;
  }
  function recordKey(scope,date,turn) { return `${scope}|${date}|${turns[parseTurn(turn)]}`; }
  function checkTarget(date,turn,expected,selected) {
    turn=parseTurn(turn);
    if (!selected.includes(turn)) throw new Error(`O turno ${turns[turn]} não está selecionado no painel.`);
    if (expected && (date !== expected.date || turn !== expected.turn)) throw new Error(`Formulário inesperado: ${date} / ${turns[turn]}; esperava ${expected.date} / ${turns[expected.turn]}.`);
    return turn;
  }
  function parseMonth(text) {
    const match = normalize(text).match(/^(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro) de (\d{4})$/);
    return match ? {year: Number(match[2]), month: months.indexOf(match[1]) + 1} : null;
  }
  function isoDate(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error("Data inválida no calendário.");
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  function parseDate(value) {
    const s = String(value).trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return isoDate(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (m) return isoDate(+m[3], +m[2], +m[1]);
    throw new Error("Não consegui confirmar a data do formulário.");
  }
  const dayNumber = text => {
    const m = normalize(text).match(/^(?:dom|seg|ter|qua|qui|sex|sab)\s*(\d{1,2})$/);
    return m ? +m[1] : null;
  };
  function buildGrid(rows) {
    const grid = [];
    rows.forEach((cells, row) => {
      grid[row] ||= [];
      let col = 0;
      cells.forEach(cell => {
        while (grid[row][col]) col++;
        for (let r = 0; r < (cell.rowSpan || 1); r++) {
          grid[row + r] ||= [];
          for (let c = 0; c < (cell.colSpan || 1); c++) grid[row + r][col + c] = cell;
        }
        col += cell.colSpan || 1;
      });
    });
    return grid;
  }
  function dateForCell(grid, row, column, month) {
    for (let r = row - 1; r >= 0; r--) {
      const day = dayNumber(grid[r]?.[column]?.textContent);
      if (day !== null) return isoDate(month.year, month.month, day);
    }
    throw new Error("Não consegui relacionar o indicador de turno ao cabeçalho do dia.");
  }
  function plan(items, from, to, ledger, scope, selectedTurns=Object.keys(turns)) {
    from = parseDate(from); to = parseDate(to);
    if (from > to) throw new Error("A data inicial precisa ser anterior à final.");
    if (!selectedTurns.length) throw new Error("Selecione pelo menos um turno.");
    selectedTurns.forEach(parseTurn);
    const seen = new Set();
    return items.filter(item => item.date >= from && item.date <= to && selectedTurns.includes(item.turn)).sort((a,b) => a.date.localeCompare(b.date) || Object.keys(turns).indexOf(a.turn)-Object.keys(turns).indexOf(b.turn)).filter(item => {
      const key=recordKey(scope,item.date,item.turn);
      if (seen.has(key)) throw new Error(`Mais de um indicador ${item.turn} para ${item.date}. Lote interrompido para conferir o calendário.`);
      seen.add(key);
      const entry = ledger[key];
      if (entry?.status === "pending") throw new Error(`Envio pendente de conferência em ${item.date} / ${turns[item.turn]}. Confira no site antes de repetir.`);
      return entry?.status !== "success";
    });
  }
  const api = {normalize, turns, parseTurn, recordKey, checkTarget, parseMonth, isoDate, parseDate, dayNumber, buildGrid, dateForCell, plan};
  globalThis.MonitoraCore = api;
  if (typeof module !== "undefined") module.exports = api;
})();
