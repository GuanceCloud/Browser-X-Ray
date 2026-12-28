// Dedicated worker. No extension APIs, persistent storage or broadcast messages.
const grants = new Map()
const timers = new Map()

function remove(key) {
  clearTimeout(timers.get(key))
  timers.delete(key)
  grants.delete(key)
}

function respond(reply, { action, key, grant }) {
  const previous = grants.get(key)
  let value
  if (action === 'entries') {
    value = Array.from(grants, ([key, item]) => [key, item.info])
  } else if (action === 'get') {
    value = previous
  } else if (action === 'replace') {
    remove(key)
    if (grant) {
      grants.set(key, grant)
      timers.set(key, setTimeout(() => remove(key), Math.max(0, grant.info.expiresAtMs - Date.now())))
    }
    value = previous
  }
  reply.postMessage({ value, empty: grants.size === 0 })
  reply.close()
}

self.onmessage = ({ ports: [port] }) => {
  port.onmessage = event => respond(port, event.data)
}
