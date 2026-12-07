const EXTENSION_ID = /^[a-p]{32}$/;
const KEY = "mfs-native-companion-id";

export function createNativeCompanion(browser, page) {
  let stored = "";
  try { stored = page.localStorage.getItem(KEY) || ""; } catch {}
  const handoff = new URLSearchParams(page.location.hash.slice(1)).get("companion");
  let id = EXTENSION_ID.test(stored) ? stored : "";
  if (EXTENSION_ID.test(handoff || "")) {
    save(handoff);
    page.history.replaceState(null,"",page.location.pathname + page.location.search);
  }

  function save(next) {
    const value = String(next || "").trim();
    if (!EXTENSION_ID.test(value)) throw new Error("Informe o ID de 32 letras do MFS Companion.");
    id = value;
    try { page.localStorage.setItem(KEY,id); } catch {}
    return id;
  }

  async function request(type, fields = {}) {
    if (!id || !browser?.runtime?.sendMessage) throw new Error("Conecte o novo MFS Companion no Opera GX.");
    return new Promise((resolve,reject) => {
      const timer = page.setTimeout(() => reject(new Error("O Companion demorou para responder. Tente novamente.")),15000);
      try {
        browser.runtime.sendMessage(id,{type,...fields},result => {
          page.clearTimeout(timer);
          if (browser.runtime.lastError) {
            reject(new Error("O Companion não respondeu. Confira se a versão nova está instalada e ativa."));
          } else if (!result?.ok) {
            reject(new Error(result?.error || "O Companion não concluiu a solicitação."));
          } else {
            resolve(result);
          }
        });
      } catch (error) {
        page.clearTimeout(timer);
        reject(error);
      }
    });
  }

  return {id:() => id,save,request};
}
