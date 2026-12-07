(() => {
  const $ = id => document.getElementById(id);
  const storedId = "mfsCompanionId";
  const validId = id => /^[a-p]{32}$/.test(id || "");
  const message = text => { $("connection-status").textContent = text; };
  let current = null;
  let timeout = 0;

  function finish(text) {
    clearTimeout(timeout);
    $("connect").disabled = false;
    message(text);
  }

  function connect(id) {
    if (!validId(id)) {
      finish("Informe o ID de 32 letras do MFS Companion.");
      return;
    }
    if (!globalThis.chrome?.runtime?.sendMessage) {
      finish("Carregue o MFS Companion neste perfil do navegador e reabra esta página pelas opções da extensão.");
      return;
    }
    current = id;
    $("connect").disabled = true;
    message("Conectando ao MFS Companion…");
    const frame = $("workspace");
    chrome.runtime.sendMessage(id,{type:"MFS_PORTAL_CONNECT"},response => {
      if (current !== id) return;
      const failure = chrome.runtime.lastError;
      if (failure || !response?.workspace) {
        finish(response?.error || "O Companion não respondeu. Confira se a versão atual está instalada e ativa neste perfil.");
        return;
      }
      try {
        const target = new URL(response.workspace);
        if (target.href.split("?")[0] !== "chrome-extension://" + id + "/attendance.html" || !target.searchParams.has("mfs")) {
          throw new Error("O Companion retornou um endereço inesperado.");
        }
        frame.src = target.href;
        timeout = setTimeout(() => {
          frame.removeAttribute("src");
          finish("A área de frequência não carregou. Reabra o portal pelas opções do Companion e tente novamente.");
        },10000);
      } catch (error) { finish(error.message); }
    });
  }

  window.addEventListener("message", event => {
    const frame = $("workspace");
    if (!current || event.origin !== "chrome-extension://" + current || event.source !== frame.contentWindow
      || event.data?.type !== "MFS_WORKSPACE_READY") return;
    try { localStorage.setItem(storedId,current); } catch {}
    finish("");
    $("connect-panel").hidden = true;
    $("reset-connection").hidden = false;
    frame.hidden = false;
  });
  $("connect-form").onsubmit = event => {
    event.preventDefault();
    connect($("extension-id").value.trim());
  };
  $("reset-connection").onclick = () => {
    current = null;
    $("workspace").hidden = true;
    $("workspace").removeAttribute("src");
    $("connect-panel").hidden = false;
    $("reset-connection").hidden = true;
    try { localStorage.removeItem(storedId); } catch {}
    finish("Informe o ID do Companion deste perfil.");
    $("extension-id").focus();
  };
  const fromLink = new URLSearchParams(location.hash.slice(1)).get("companion");
  let saved;
  try { saved = localStorage.getItem(storedId); } catch {}
  const id = validId(fromLink) ? fromLink : saved;
  if (validId(id)) {
    $("extension-id").value = id;
    if (fromLink) history.replaceState(null,"",location.pathname + location.search);
    connect(id);
  }
})();
