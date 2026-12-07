(() => {
  const $ = id => document.getElementById(id);
  const url = new URL(globalThis.MfsPortal.defaultPortal);
  $("portal-url").textContent = url.href;
  $("companion-id").value = chrome.runtime.id;
  $("open-portal").onclick = async () => {
    url.hash = new URLSearchParams({companion:chrome.runtime.id}).toString();
    await chrome.tabs.create({url:url.href}).catch(error => {
      $("settings-status").textContent = error.message;
    });
  };
})();
