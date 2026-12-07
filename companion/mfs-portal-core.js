(() => {
  const defaultPortal = "https://vilhenach.github.io/mfs-mobi/";
  const portal = new URL(defaultPortal);

  function matchesPortal(value) {
    try {
      const page = new URL(value);
      return page.origin === portal.origin && !page.username && !page.password
        && [portal.pathname,portal.pathname + "index.html"].includes(page.pathname);
    } catch {
      return false;
    }
  }

  const api = {defaultPortal,origin:portal.origin,matchesPortal};
  globalThis.MfsPortal = api;
  if (typeof module !== "undefined") module.exports = api;
})();
