const assert = require("assert")
const fs = require("fs")
const http = require("http")
const path = require("path")
const vm = require("vm")

const source = fs.readFileSync(path.join(__dirname, "..", "src", "pkjs", "index.js"), "utf8")

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on("data", (chunk) => chunks.push(chunk))
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8")
      if (!raw) {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch (error) {
        reject(error)
      }
    })
    request.on("error", reject)
  })
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

function createServerState() {
  return {
    requests: [],
    permissionReplies: [],
    prompts: [],
    sessions: [
      {
        id: "ses_running",
        title: "Pebble Watch",
        directory: "/repo/pebblecode",
        agent: "build",
      },
      {
        id: "ses_blocked",
        title: "API Bridge",
        directory: "/repo/opencode",
        agent: "review",
      },
      {
        id: "ses_done",
        title: "Docs",
        directory: "/repo/docs",
        agent: "writer",
      },
    ],
  }
}

function createMockOpencodeServer(state) {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1")
    const body = await readBody(request)
    state.requests.push({
      method: request.method,
      path: url.pathname,
      search: url.search,
      auth: request.headers.authorization,
      body,
    })

    if (request.headers.authorization !== "Basic b3BlbmNvZGU6c2VjcmV0") {
      sendJson(response, 401, { error: "unauthorized" })
      return
    }

    if (request.method === "GET" && url.pathname === "/experimental/session") {
      sendJson(response, 200, state.sessions)
      return
    }

    if (request.method === "GET" && url.pathname === "/session/status") {
      const directory = url.searchParams.get("directory")
      if (directory === "/repo/pebblecode") {
        sendJson(response, 200, { ses_running: { type: "busy" } })
        return
      }
      sendJson(response, 200, {})
      return
    }

    if (request.method === "GET" && url.pathname === "/api/permission") {
      const directory = url.searchParams.get("directory")
      if (directory === "/repo/opencode") {
        sendJson(response, 200, [
          {
            id: "per_1",
            sessionID: "ses_blocked",
            permission: "edit",
            patterns: ["src/pkjs/index.js"],
            metadata: {},
            always: ["src/pkjs/index.js"],
          },
        ])
        return
      }
      sendJson(response, 200, [])
      return
    }

    if (request.method === "GET" && url.pathname === "/api/question") {
      sendJson(response, 200, [])
      return
    }

    if (request.method === "GET" && url.pathname === "/api/session/ses_running/message") {
      sendJson(response, 200, [
        {
          info: { role: "assistant", time: { created: 10 } },
          parts: [{ type: "text", text: "Still compiling the watch app." }],
        },
      ])
      return
    }

    if (request.method === "GET" && url.pathname === "/api/session/ses_blocked/message") {
      sendJson(response, 200, [
        {
          info: { role: "assistant", time: { created: 20 }, finish: "stop" },
          parts: [{ type: "text", text: "I need permission to edit the bridge." }],
        },
      ])
      return
    }

    if (request.method === "GET" && url.pathname === "/api/session/ses_done/message") {
      sendJson(response, 200, [
        {
          info: { role: "user", time: { created: 25 } },
          parts: [{ type: "text", text: "Write the install notes." }],
        },
        {
          info: { role: "assistant", time: { created: 30 }, finish: "stop" },
          parts: [{ type: "text", text: "Install notes are drafted. They include Tailscale setup." }],
        },
      ])
      return
    }

    if (request.method === "POST" && url.pathname === "/api/permission/per_1/reply") {
      state.permissionReplies.push({ search: url.search, body })
      sendJson(response, 200, true)
      return
    }

    if (request.method === "POST" && url.pathname === "/api/session/ses_done/prompt_async") {
      state.prompts.push({ search: url.search, body })
      response.writeHead(204)
      response.end()
      return
    }

    sendJson(response, 404, { error: "not found" })
  })
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(server.address().port)
    })
  })
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

function createXMLHttpRequest() {
  function NodeXMLHttpRequest() {
    this.headers = {}
    this.readyState = 0
    this.status = 0
    this.responseText = ""
    this.timeout = 0
  }

  NodeXMLHttpRequest.prototype.open = function open(method, url) {
    this.method = method
    this.url = url
  }

  NodeXMLHttpRequest.prototype.setRequestHeader = function setRequestHeader(key, value) {
    this.headers[key] = value
  }

  NodeXMLHttpRequest.prototype.send = function send(body) {
    const parsed = new URL(this.url)
    const options = {
      method: this.method,
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      headers: this.headers,
    }

    const request = http.request(options, (response) => {
      const chunks = []
      response.on("data", (chunk) => chunks.push(chunk))
      response.on("end", () => {
        this.readyState = 4
        this.status = response.statusCode
        this.responseText = Buffer.concat(chunks).toString("utf8")
        if (this.onreadystatechange) this.onreadystatechange()
      })
    })

    request.on("error", () => {
      this.readyState = 4
      this.status = 0
      if (this.onerror) this.onerror()
    })

    if (this.timeout) {
      request.setTimeout(this.timeout, () => {
        request.destroy()
        if (this.ontimeout) this.ontimeout()
      })
    }

    if (body) request.write(body)
    request.end()
  }

  return NodeXMLHttpRequest
}

function createBridge(baseUrl) {
  let storedSettings = JSON.stringify({ baseUrl, username: "opencode", password: "secret" })
  const storedValues = {}
  const listeners = {}
  const sentMessages = []
  const context = {
    console,
    setTimeout,
    localStorage: {
      getItem(key) {
        if (key === "opencode_settings") return storedSettings
        return storedValues[key] || null
      },
      setItem(key, value) {
        if (key === "opencode_settings") {
          storedSettings = value
          return
        }
        storedValues[key] = value
      },
    },
    Pebble: {
      addEventListener(name, handler) {
        listeners[name] = handler
      },
      openURL() {},
      sendAppMessage(message, success) {
        sentMessages.push(message)
        if (success) success()
      },
    },
    XMLHttpRequest: createXMLHttpRequest(),
    URL,
  }
  vm.createContext(context)
  vm.runInContext(source, context)
  return { listeners, sentMessages }
}

function waitFor(predicate) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    function tick() {
      const value = predicate()
      if (value) {
        resolve(value)
        return
      }
      if (Date.now() - started > 3000) {
        reject(new Error("timed out waiting for bridge event"))
        return
      }
      setTimeout(tick, 10)
    }
    tick()
  })
}

async function main() {
  const state = createServerState()
  const server = createMockOpencodeServer(state)
  const port = await listen(server)

  try {
    const bridge = createBridge(`http://127.0.0.1:${port}`)
    bridge.listeners.ready()

    await waitFor(() => bridge.sentMessages.find((message) => message.cmd === 3))
    assert.ok(bridge.sentMessages.find((message) => message.session_id === "ses_running"))

    await waitFor(() =>
      bridge.sentMessages.find((message) => message.session_id === "ses_blocked" && message.status === "Needs input"),
    )

    const bySession = (sessionID) => {
      const matches = bridge.sentMessages.filter((message) => message.session_id === sessionID)
      return matches[matches.length - 1]
    }
    const running = bySession("ses_running")
    const blocked = bySession("ses_blocked")
    const done = bySession("ses_done")

    assert.strictEqual(running.status, "Running")
    assert.strictEqual(blocked.status, "Needs input")
    assert.match(blocked.summary, /Needs permission: edit on src\/pkjs\/index\.js/)
    assert.strictEqual(blocked.request_id, "per_1")
    assert.strictEqual(done.status, "Done")

    bridge.listeners.appmessage({ payload: { cmd: 7, session_id: "ses_done", index: 2 } })
    const contextMessage = await waitFor(() => bridge.sentMessages.find((message) => message.cmd === 7))
    assert.match(contextMessage.context, /You: Write the install notes/)
    assert.match(contextMessage.context, /Agent: Install notes are drafted/)

    bridge.listeners.appmessage({
      payload: {
        cmd: 5,
        session_id: "ses_blocked",
        request_id: "per_1",
        request_kind: "permission",
        prompt: "yes",
      },
    })
    await waitFor(() => state.permissionReplies.length === 1)
    assert.strictEqual(state.permissionReplies[0].search, "?directory=%2Frepo%2Fopencode")
    assert.strictEqual(state.permissionReplies[0].body.reply, "once")

    bridge.listeners.appmessage({ payload: { cmd: 5, session_id: "ses_done", prompt: "continue" } })
    await waitFor(() => state.prompts.length === 1)
    assert.strictEqual(state.prompts[0].search, "?directory=%2Frepo%2Fdocs")
    assert.match(state.prompts[0].body.parts[0].text, /sent from the user's Pebble watch/)
    assert.match(state.prompts[0].body.parts[0].text, /last five sentences/)

    assert.ok(state.requests.every((request) => request.auth === "Basic b3BlbmNvZGU6c2VjcmV0"))
  } finally {
    await close(server)
  }
}

main()
  .then(() => {
    console.log("bridge integration tests passed")
  })
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
