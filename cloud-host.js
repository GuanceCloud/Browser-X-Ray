// Only the extension service worker can transfer a private reply channel.
// The document owns the worker for the duration of an active grant.
const memory = new Worker('cloud-memory.js')
navigator.serviceWorker.addEventListener('message', event => {
  const port = event.ports[0]
  if (!port || event.data?.type !== 'xray-memory' || event.source?.scriptURL !== chrome.runtime.getURL('worker.js')) return
  memory.postMessage(null, [port])
})
