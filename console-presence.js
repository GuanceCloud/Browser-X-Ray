// Isolated world, top frame only. A canceled event is a UI hint, never proof of identity.
if (!globalThis.xrayConsolePresence) {
  globalThis.xrayConsolePresence = true
  const probe = event => {
    if (event.target !== document || !event.cancelable || !/\/rum\/(list|setting|viewer)(\/|$)/.test(location.pathname)) return
    if (chrome.runtime?.id) event.preventDefault()
  }
  document.addEventListener('browser-xray:probe:v1', probe)
  document.addEventListener('guance:browser-xray:probe:v1', probe) // Older consoles.
}
