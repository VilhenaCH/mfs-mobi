(() => {
  if (globalThis.__monitoraAssistant) return;
  globalThis.__monitoraAssistant = true;
  const C = globalThis.MonitoraCore;
  const defaults = {
    reason: "Escola OffLine",
    description: "A escola não possuía o equipamento para captura da frequência",
    from: "2026-02-20", to: "2026-02-28", turns:["M","T","N","I"]
  };
  const host = document.createElement("div");
  host.id = "monitora-assistente-local";
  host.style.cssText = "position:fixed;right:16px;top:16px;z-index:2147483647;display:none";
  document.documentElement.append(host);
  const shadow = host.attachShadow({mode:"open"});
  shadow.innerHTML = `<style>
    *{box-sizing:border-box}section{width:350px;max-height:92vh;overflow:auto;background:#f8fafc;color:#172033;border:1px solid #bac8d7;border-radius:12px;box-shadow:0 10px 45px #0005;padding:18px;font:14px/1.45 system-ui}
    h2{font-size:17px;margin:0 0 10px}label{display:block;font-weight:600;margin:10px 0 4px}input,select,textarea{width:100%;font:inherit;border:1px solid #acbbcd;border-radius:6px;padding:8px;background:white;color:#172033}textarea{height:92px;resize:vertical}.dates{display:flex;gap:10px}.dates>div{flex:1;min-width:0}
    button{font:600 13px system-ui;border:0;border-radius:6px;padding:10px;cursor:pointer;background:#dfe7ef;color:#172033;margin:8px 4px 0 0}button.primary{background:#007f78;color:white}button.stop{background:#a62b37;color:white}button:disabled{opacity:.45;cursor:default}.small{font-size:12px;color:#506076}#status{white-space:pre-wrap;border-top:1px solid #d6dfe9;margin-top:12px;padding-top:10px;max-height:170px;overflow:auto}#close{float:right;padding:2px 7px;margin:0}#preview{max-height:130px;overflow:auto;font-size:12px}strong{color:#00756e}
    .turns{display:flex;gap:8px;flex-wrap:wrap;border:1px solid #acbbcd;border-radius:6px;padding:8px;margin:10px 0}.turns label{margin:0;font-size:13px}.turns input{width:auto;margin-right:4px}
    </style><section><button id="close" aria-label="Ocultar painel">×</button><h2>MFS Companion</h2>
    <button id="attendance" class="primary">Consultar frequência por escola</button>
    <button id="mfs-hub">MFS Mobi</button>
    <h2>Justificativas</h2>
    <div class="small">Justificativas para os turnos selecionados na escola aberta. Somente indicadores vermelhos são processados.</div>
    <fieldset class="turns"><legend>Turnos do lote</legend><label><input type="checkbox" id="turn-M" checked>M · Manhã</label><label><input type="checkbox" id="turn-T" checked>T · Tarde</label><label><input type="checkbox" id="turn-N" checked>N · Noite</label><label><input type="checkbox" id="turn-I" checked>I · Integral</label></fieldset>
    <label for="reason">Motivo do lote</label><select id="reason"><option>Equipamento enviado para manutencao</option><option>Escola OffLine</option><option>Falta de Energia</option><option>Falta de operador de sistema</option></select>
    <label for="description">Descrição do lote</label><textarea id="description"></textarea>
    <div class="dates"><div><label for="from">De</label><input type="date" id="from"></div><div><label for="to">Até</label><input type="date" id="to"></div></div>
    <button id="review">1. Revisar lote</button><button class="primary" id="start" disabled>2. Enviar lote</button><button class="stop" id="stop" disabled>Parar</button>
    <div id="preview"></div><button id="fill">Preencher janela atual</button><button id="one">Enviar janela atual</button>
    <div class="small">“Preencher” permite testar antes do primeiro envio. Um envio sem confirmação interrompe o lote. “Parar” aguarda o resultado do envio já iniciado.</div>
    <div id="status" role="status">Abra o calendário letivo e revise o período.</div></section>`;
  const $ = id => shadow.getElementById(id);
  let running = false, stopped = false, prepared = null, ledger = {};
  const scope = () => `${location.origin}${location.pathname}${location.hash.split("?")[0]}`;
  const log = text => { $("status").textContent = text; };
  const visible = el => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none";
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const text = el => C.normalize(el?.textContent);
  const turnIds=Object.keys(C.turns).map(turn=>`turn-${turn}`);
  const settings = () => ({reason:$("reason").value,description:$("description").value.trim(),from:$("from").value,to:$("to").value,turns:Object.keys(C.turns).filter(turn=>$(`turn-${turn}`).checked)});
  function ensureConfig(config) {
    if (!config.reason || !config.description) throw new Error("Preencha motivo e descrição antes de continuar.");
    if (!config.turns.length) throw new Error("Selecione pelo menos um turno.");
    if (!/\/escola\/\d+/.test(scope())) throw new Error("Abra o calendário de uma escola no Monitora.");
  }
  async function waitFor(fn, message, timeout=20000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) { const result = fn(); if (result) return result; await sleep(150); }
    throw new Error(message);
  }
  function dialog() {
    const candidates = [...document.querySelectorAll('[role="dialog"],.modal,.modal-dialog')].filter(el => visible(el) && text(el).includes("registro de motivo") && el.querySelector("textarea"));
    const deepest = candidates.filter(a => !candidates.some(b => a !== b && a.contains(b)));
    if (deepest.length !== 1) return null;
    return deepest[0];
  }
  function labelField(root, name, selector) {
    const labels = [...root.querySelectorAll("label")].filter(el => C.normalize(el.textContent).replace(/:$/, "") === name);
    if (labels.length !== 1) throw new Error(`Não consegui identificar o campo ${name}.`);
    const label = labels[0];
    let field = label.htmlFor ? document.getElementById(label.htmlFor) : null;
    if (!field || !root.contains(field) || !field.matches(selector)) {
      const group = label.closest(".form-group,.form-field") || label.parentElement;
      const fields = [...group.querySelectorAll(selector)];
      if (fields.length !== 1) throw new Error(`Campo ${name} ambíguo. Nenhum envio realizado.`);
      field = fields[0];
    }
    return field;
  }
  function fields(root) {
    const dateField = labelField(root,"data","input");
    const reason = labelField(root,"motivos","select");
    const turn = labelField(root,"turnos","select");
    const description = labelField(root,"descricao","textarea");
    const date = C.parseDate(dateField.value);
    const turnText = turn.selectedOptions[0]?.textContent || turn.value;
    const turnCode=C.parseTurn(turnText);
    return {date, reason, turn, turnCode, description};
  }
  function nativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(proto,"value").set.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true})); el.dispatchEvent(new Event("change",{bubbles:true}));
  }
  function fill(root, config, expected) {
    const f = fields(root);
    C.checkTarget(f.date,f.turnCode,expected,config.turns);
    const options = [...f.reason.options].filter(o => C.normalize(o.textContent) === C.normalize(config.reason));
    if (options.length !== 1) throw new Error(`O motivo “${config.reason}” não foi encontrado de forma única.`);
    nativeValue(f.reason,options[0].value); nativeValue(f.description,config.description);
    if (f.description.value !== config.description || f.reason.value !== options[0].value) throw new Error("Não foi possível confirmar o preenchimento.");
    return f;
  }
  function button(root, caption) {
    const matches = [...root.querySelectorAll("button,input[type=submit],a.btn")].filter(el => visible(el) && C.normalize(el.textContent || el.value) === caption);
    if (matches.length !== 1) throw new Error(`Botão ${caption} não encontrado de forma única.`);
    return matches[0];
  }
  function success(root) { return /mensagem enviad[ao] com sucesso/.test(text(root)); }
  async function writeLedger() { await chrome.storage.local.set({monitoraLedger:ledger}); }
  async function submit(root,config,expected,currentScope) {
    if (scope() !== currentScope) throw new Error("A escola/página mudou. Lote interrompido.");
    if (success(root)) throw new Error("Esta janela já mostra sucesso. Feche-a para evitar um envio duplicado.");
    const f = fill(root,config,expected);
    const key = C.recordKey(currentScope,f.date,f.turnCode);
    if (ledger[key]) throw new Error(`Já existe envio ${ledger[key].status === "success" ? "confirmado" : "pendente de conferência"} para ${f.date} / ${C.turns[f.turnCode]}.`);
    const send = button(root,"enviar");
    if (send.disabled) throw new Error("O botão Enviar está desabilitado.");
    if (stopped) throw new Error("Interrompido antes do envio.");
    ledger[key] = {status:"pending",time:new Date().toISOString()};
    await writeLedger();
    if (scope() !== currentScope || stopped) {
      delete ledger[key]; await writeLedger(); throw new Error("Interrompido antes do envio.");
    }
    send.click();
    await waitFor(() => success(root),`Sem confirmação de sucesso em ${f.date} / ${C.turns[f.turnCode]}. Não repita automaticamente: confira o registro no site.`,30000);
    ledger[key] = {status:"success",time:new Date().toISOString()}; await writeLedger();
    return {date:f.date,turn:f.turnCode};
  }
  async function closeDialog(root) {
    const x = [...root.querySelectorAll("button.close,[data-dismiss=modal],.modal-header button")].find(el => visible(el) && /×|✕|x|fechar/i.test(el.textContent || el.getAttribute("aria-label") || ""));
    (x || button(root,"fechar")).click();
    await waitFor(() => !dialog(),"A janela não fechou. Lote interrompido.");
  }
  function candidates() {
    const headings = [];
    const walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let node; while ((node = walker.nextNode())) {
      const month = C.parseMonth(node.textContent);
      if (month && visible(node.parentElement)) headings.push({node,month});
    }
    const result = [];
    for (const table of document.querySelectorAll("table")) {
      if (!visible(table)) continue;
      const heading = headings.filter(h => h.node.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1);
      if (!heading) continue;
      const grid = C.buildGrid([...table.rows].map(row => [...row.cells]));
      const visited = new Set();
      grid.forEach((row, r) => row.forEach((cell,c) => {
        if (visited.has(cell)) return; visited.add(cell);
        const ns = [...cell.querySelectorAll("a,button,span,div")].filter(el => visible(el) && Object.hasOwn(C.turns,el.textContent.trim()) && ![...el.children].some(child => child.textContent.trim() === el.textContent.trim()));
        for (const el of ns) {
          let color = getComputedStyle(el).backgroundColor;
          if (color === "rgba(0, 0, 0, 0)" && el.parentElement !== cell) color = getComputedStyle(el.parentElement).backgroundColor;
          const rgb = color.match(/[\d.]+/g)?.map(Number);
          if (!rgb || rgb[0] < 150 || rgb[1] > 140 || rgb[2] > 140) continue;
          result.push({date:C.dateForCell(grid,r,c,heading.month),turn:el.textContent.trim(),node:el});
        }
      }));
    }
    return result;
  }
  function lock(value) {
    running=value;
    for(const id of ["reason","description","from","to","review","fill","one",...turnIds]) $(id).disabled=value;
    $("start").disabled=true; $("stop").disabled=!value;
  }
  async function guarded(work) {
    if(running) return;
    stopped=false; lock(true);
    try { await work(); } catch(error) { log(`Parei: ${error.message}`); }
    finally { lock(false); prepared=null; }
  }
  $("close").onclick=() => {host.style.display="none";};
  $("attendance").onclick=async () => {
    try {
      const result = await chrome.runtime.sendMessage({type:"MONITORA_OPEN_ATTENDANCE"});
      if (result?.error) throw new Error(result.error);
    } catch (error) {
      log(error.message);
    }
  };
  $("mfs-hub").onclick=async () => {
    try {
      const result = await chrome.runtime.sendMessage({type:"MFS_OPEN_OPTIONS"});
      if (result?.error) throw new Error(result.error);
    } catch (error) { log(error.message); }
  };
  $("stop").onclick=() => {stopped=true; log("Parada solicitada. Aguardando o resultado de um eventual envio em andamento.");};
  for(const id of ["reason","description","from","to",...turnIds]) $(id).addEventListener("input",() => {prepared=null;$("start").disabled=true;$("preview").textContent="Revise novamente após alterar os dados.";});
  $("review").onclick=async () => {
    try {
      const config=settings(); ensureConfig(config);
      if(dialog()) throw new Error("Feche a janela de registro antes de revisar o calendário.");
      ledger=(await chrome.storage.local.get("monitoraLedger")).monitoraLedger || {};
      const items=C.plan(candidates(),config.from,config.to,ledger,scope(),config.turns);
      if(!items.length) throw new Error("Nenhum indicador vermelho novo encontrado para os turnos selecionados no período. Abra o calendário letivo ou confira o histórico local.");
      if(items.length>300) throw new Error("Use lotes de até 300 registros (data e turno).");
      prepared={config,scope:scope(),targets:items.map(({date,turn})=>({date,turn}))};
      await chrome.storage.local.set({monitoraSettings:config});
      $("preview").textContent=`${items.length} registro(s): ${prepared.targets.map(item=>`${item.date.split("-").reverse().join("/")} · ${C.turns[item.turn]}`).join(", ")}`;
      $("start").disabled=false;
      log("Confira as datas, o motivo e a descrição. Clique em Enviar lote para registrar todos os dias listados.");
    } catch(error) {prepared=null;$("start").disabled=true;log(error.message);}
  };
  $("start").onclick=() => {
    const batch=prepared; if(!batch) return;
    guarded(async () => {
      let done=0;
      for(const target of batch.targets) {
        const {date,turn}=target;
        if(stopped) break;
        if(scope()!==batch.scope) throw new Error("A escola/página mudou.");
        if(dialog()) throw new Error("Há uma janela de registro aberta inesperadamente.");
        const matches=candidates().filter(item=>item.date===date && item.turn===turn);
        if(matches.length!==1) throw new Error(`Não consegui localizar um único ${turn} vermelho em ${date}.`);
        log(`Enviando ${done+1}/${batch.targets.length}: ${date} / ${C.turns[turn]}`);
        matches[0].node.click();
        const root=await waitFor(dialog,"A janela Registro de Motivo não abriu.");
        await submit(root,batch.config,target,batch.scope);
        done++; log(`Confirmados: ${done}/${batch.targets.length}. Último: ${date} / ${C.turns[turn]}.`);
        await closeDialog(root); await sleep(700);
      }
      log(`${stopped?"Interrompido":"Concluído"}. ${done}/${batch.targets.length} envio(s) confirmado(s).`);
    });
  };
  $("fill").onclick=() => guarded(async () => {
    const config=settings();ensureConfig(config);const root=dialog();
    if(!root) throw new Error("Abra um indicador vermelho (M, T, N ou I) no calendário primeiro.");
    const f=fill(root,config);log(`Preenchido: ${f.date}, turno ${C.turns[f.turnCode]}. Confira os campos antes de enviar.`);
    await chrome.storage.local.set({monitoraSettings:config});
  });
  $("one").onclick=() => guarded(async () => {
    const config=settings();ensureConfig(config);const root=dialog();
    if(!root) throw new Error("Abra um indicador vermelho (M, T, N ou I) no calendário primeiro.");
    ledger=(await chrome.storage.local.get("monitoraLedger")).monitoraLedger || {};
    const target=await submit(root,config,null,scope());log(`Envio confirmado para ${target.date} / ${C.turns[target.turn]}.`);
  });
  chrome.runtime.onMessage.addListener(message => {
    if(message.type==="MONITORA_TOGGLE") host.style.display=host.style.display==="none"?"block":"none";
    if(message.type==="MONITORA_OPEN_JUSTIFICATIONS") host.style.display="block";
  });
  chrome.storage.local.get("monitoraSettings").then(data => {
    const config={...defaults,...data.monitoraSettings};
    for(const id of ["reason","description","from","to"]) $(id).value=config[id];
    for(const turn of Object.keys(C.turns)) $(`turn-${turn}`).checked=config.turns.includes(turn);
  });
})();
