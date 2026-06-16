const assert = require("assert")
const fs = require("fs")
const path = require("path")
const vm = require("vm")

const source = fs.readFileSync(path.join(__dirname, "..", "src", "pkjs", "index.js"), "utf8")
let storedSettings = null
let storedValues = {}
let routes = {}
let calls = []
let sentMessages = []

function FakeXMLHttpRequest() {
  this.headers = {}
  this.readyState = 0
  this.status = 0
  this.responseText = ""
}

FakeXMLHttpRequest.prototype.open = function open(method, url) {
  this.method = method
  this.url = url
}

FakeXMLHttpRequest.prototype.setRequestHeader = function setRequestHeader(key, value) {
  this.headers[key] = value
}

FakeXMLHttpRequest.prototype.send = function send(body) {
  const parsed = new URL(this.url)
  const rawKey = `${this.method} ${parsed.pathname}${parsed.search}`
  parsed.searchParams.delete("_oc")
  const key = `${this.method} ${parsed.pathname}${parsed.search}`
  const route = routes[key] || routes[`${this.method} ${parsed.pathname}`]
  calls.push({ key, rawKey, body: body ? JSON.parse(body) : undefined, headers: this.headers })
  this.readyState = 4
  if (!route) {
    this.status = 404
    this.responseText = ""
  } else {
    this.status = route.status || 200
    this.responseText = route.body === undefined ? "" : JSON.stringify(route.body)
  }
  this.onreadystatechange()
}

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
    removeItem(key) {
      if (key === "opencode_settings") {
        storedSettings = null
        return
      }
      delete storedValues[key]
    },
    clear() {
      storedSettings = null
      storedValues = {}
    },
  },
  Pebble: {
    addEventListener() {},
    openURL() {},
    sendAppMessage(message, success) {
      sentMessages.push(message)
      if (success) success()
    },
  },
  XMLHttpRequest: FakeXMLHttpRequest,
  URL,
}

vm.createContext(context)
vm.runInContext(source, context)

function assertJsonEqual(actual, expected) {
  assert.strictEqual(JSON.stringify(actual), JSON.stringify(expected))
}

assertJsonEqual(context.settings(), {
  baseUrl: "",
  username: "opencode",
  password: "",
})

storedSettings = JSON.stringify({
  baseUrl: "http://old-host:4096",
  username: "bad",
  password: "bad",
})
context.localStorage.setItem("opencode_build_label", "v0.1.0")
assertJsonEqual(context.settings(), {
  baseUrl: "http://old-host:4096",
  username: "bad",
  password: "bad",
})

storedSettings = JSON.stringify({
  baseUrl: "http://wills-macbook-pro-5:4096",
  username: "",
  password: "",
})
assertJsonEqual(context.settings(), {
  baseUrl: "",
  username: "opencode",
  password: "",
})

assertJsonEqual(
  context.buildQuestionAnswers(
    {
      questions: [
        {
          question: "Deploy now?",
          options: [
            { label: "Deploy", description: "Deploy now" },
            { label: "Skip", description: "Do not deploy" },
          ],
          custom: false,
        },
      ],
    },
    "deploy please",
  ),
  [["Deploy"]],
)

assertJsonEqual(
  context.buildQuestionAnswers(
    {
      questions: [
        {
          question: "Which checks?",
          options: [
            { label: "Tests", description: "Run tests" },
            { label: "Lint", description: "Run lint" },
          ],
          multiple: true,
          custom: false,
        },
      ],
    },
    "tests and lint",
  ),
  [["Tests", "Lint"]],
)

assertJsonEqual(
  context.buildQuestionAnswers(
    {
      questions: [
        { question: "First?", options: [], custom: true },
        { question: "Second?", options: [], custom: true },
      ],
    },
    "one; two",
  ),
  [["one"], ["two"]],
)

assert.strictEqual(
  context.buildQuestionAnswers(
    {
      questions: [
        { question: "First?", options: [], custom: true },
        { question: "Second?", options: [], custom: true },
      ],
    },
    "one answer only",
  ),
  null,
)

assert.match(
  context.pendingSummary({
    kind: "permission",
    request: { action: "edit", resources: ["src/main.c"] },
  }),
  /Needs permission: edit/,
)

assert.match(
  context.pendingSummary({
    kind: "permission",
    request: { permission: "edit", patterns: ["src/pkjs/index.js"] },
  }),
  /Needs permission: edit on src\/pkjs\/index\.js/,
)

assert.match(
  context.pendingSummary({
    kind: "question",
    request: {
      questions: [
        {
          question: "Continue?",
          options: [{ label: "Yes", description: "Continue" }],
        },
      ],
    },
  }),
  /Question: Continue\?/,
)

assert.strictEqual(
  context.statusFromMessages([
    {
      info: { role: "assistant", time: { created: 1 } },
      parts: [{ type: "text", text: "Working" }],
    },
  ]),
  "Running",
)

assert.strictEqual(
  context.statusFromMessages([
    {
      info: { role: "assistant", time: { created: 1 }, finish: "stop" },
      parts: [{ type: "text", text: "Done. Short summary." }],
    },
  ]),
  "Done",
)

assert.strictEqual(
  context.statusFromMessages([
    {
      info: { role: "assistant", time: { created: 1 }, finish: "stop" },
      parts: [{ type: "text", text: "Older done response." }],
    },
    {
      info: { role: "user", time: { created: 2 } },
      parts: [{ type: "text", text: "Continue please." }],
    },
  ]),
  "Running",
)

assert.strictEqual(context.statusFromRuntimeStatus({ type: "busy" }), "Running")
assert.strictEqual(context.summaryFromRuntimeStatus({ type: "retry", message: "rate limited" }), "Retrying: rate limited")
assert.strictEqual(context.compactTail("Alpha Beta Gamma Delta", 12), "...mma Delta")

assert.strictEqual(
  context.summaryFromMessages([
    {
      info: { role: "assistant", time: { created: 1 }, finish: "stop" },
      parts: [{ type: "text", text: "One. Two. Three. Four. Five. Six." }],
    },
  ]),
  "Two. Three. Four. Five. Six.",
)

assert.strictEqual(
  context.summaryFromMessages([
    {
      info: { role: "assistant", time: { created: 1 }, finish: "stop" },
      parts: [{ type: "text", text: "Older summary." }],
    },
    {
      info: { role: "assistant", time: { created: 2 }, finish: "stop" },
      parts: [{ type: "text", text: "Newer summary." }],
    },
  ]),
  "Newer summary.",
)

assert.match(
  context.contextFromMessages([
    {
      info: { role: "user", time: { created: 1 } },
      parts: [{ type: "text", text: "Please continue" }],
    },
    {
      info: { role: "assistant", time: { created: 2 }, finish: "stop" },
      parts: [{ type: "text", text: "Continuing now." }],
    },
  ]),
  /You: Please continue/,
)

storedSettings = JSON.stringify({ baseUrl: "http://100.64.0.10:4096", username: "opencode", password: "secret" })
routes = {
  "GET /session/status?directory=%2Frepo%2Fpebblecode": { body: { ses_1: { type: "busy" } } },
  "GET /api/permission?directory=%2Frepo%2Fpebblecode": { body: [] },
  "GET /api/question?directory=%2Frepo%2Fpebblecode": { body: [] },
  "GET /experimental/session?limit=20": {
    body: [
      {
        id: "ses_1",
        title: "Pebble client",
        directory: "/repo/pebblecode",
        agent: "build",
      },
    ],
  },
  "GET /api/session/ses_1/message?limit=8&directory=%2Frepo%2Fpebblecode": {
    body: [
      {
        info: { role: "assistant", time: { created: 1 }, finish: "stop" },
        parts: [{ type: "text", text: "Built the app. It is ready." }],
      },
    ],
  },
}
calls = []
sentMessages = []
context.refreshSessions()

assert.ok(sentMessages.some((message) => message.cmd === 8 && message.status === "v0.1.2 100.64.0.10:4096"))
assert.ok(sentMessages.some((message) => message.cmd === 8 && message.status === "Found 1 session via exp"))
assert.ok(calls.some((call) => call.key === "GET /api/session?limit=20"))
assert.ok(calls.some((call) => call.key === "GET /experimental/session?limit=20"))
assert.ok(calls.some((call) => call.rawKey.match(/^GET \/api\/session\?limit=20&_oc=/)))
assert.ok(calls.some((call) => call.key === "GET /session/status?directory=%2Frepo%2Fpebblecode"))
assert.ok(!calls.some((call) => call.key === "GET /api/session/status?directory=%2Frepo%2Fpebblecode"))
assert.ok(calls.some((call) => call.key === "GET /api/permission?directory=%2Frepo%2Fpebblecode"))
assert.ok(sentMessages.some((message) => message.summary === "Built the app. It is ready."))
assert.ok(sentMessages.some((message) => message.status === "Running"))
assert.ok(calls[0].headers.Authorization)

calls = []
sentMessages = []
context.refreshSessions()

assert.strictEqual(sentMessages.filter((message) => message.cmd === 2).length, 1)
assert.ok(sentMessages.some((message) => message.summary === "Built the app. It is ready."))

routes = {
  "GET /api/session?limit=20": { body: { data: [] } },
  "GET /experimental/session?limit=20": {
    body: [
      {
        id: "ses_1",
        title: "Pebble client",
        directory: "/repo/pebblecode",
        agent: "build",
      },
    ],
  },
  "GET /session/status?directory=%2Frepo%2Fpebblecode": { body: {} },
  "GET /permission?directory=%2Frepo%2Fpebblecode": { body: [] },
  "GET /question?directory=%2Frepo%2Fpebblecode": { body: [] },
  "GET /session/ses_1/message?limit=8&directory=%2Frepo%2Fpebblecode": { body: [] },
}
calls = []
sentMessages = []
context.cachedSessions = {}
context.refreshSessions()

assert.ok(calls.some((call) => call.key === "GET /api/session?limit=20"))
assert.ok(calls.some((call) => call.key === "GET /experimental/session?limit=20"))
assert.ok(sentMessages.some((message) => message.cmd === 8 && message.status === "Found 1 session via exp"))
assert.ok(sentMessages.some((message) => message.cmd === 3 && message.total === 1))

routes = {
  "GET /experimental/session?limit=20": { status: 404 },
  "GET /api/session?limit=20": { body: [] },
}
calls = []
sentMessages = []
context.refreshSessions()

assert.ok(calls.some((call) => call.key === "GET /experimental/session?limit=20"))
assert.ok(calls.some((call) => call.key === "GET /api/session?limit=20"))
assert.ok(sentMessages.some((message) => message.cmd === 8 && message.status === "Found 0 sessions via api"))
assert.ok(sentMessages.some((message) => message.cmd === 8 && message.status === "api 0 exp err 404"))
assert.ok(sentMessages.some((message) => message.cmd === 3 && message.total === 0))

routes = {
  "POST /permission/perm_1/reply?directory=%2Frepo%2Fpebblecode": { status: 204 },
  "POST /api/permission/perm_1/reply?directory=%2Frepo%2Fpebblecode": { status: 404 },
  "POST /api/session/ses_1/permission/perm_1/reply?directory=%2Frepo%2Fpebblecode": { status: 204 },
}
calls = []
sentMessages = []
context.cachedSessions = { ses_1: { id: "ses_1", fullDirectory: "/repo/pebblecode" } }
let permissionDone = false
context.replyPermission("ses_1", "perm_1", "yes", (done) => {
  permissionDone = done
})

assert.strictEqual(permissionDone, true)
assert.strictEqual(calls[0].body.reply, "once")

routes = {
  "POST /session/ses_1/prompt_async?directory=%2Frepo%2Fpebblecode": { status: 204 },
}
calls = []
sentMessages = []
context.cachedSessions = { ses_1: { id: "ses_1", fullDirectory: "/repo/pebblecode" } }
context.promptSession("ses_1", "continue")

assert.strictEqual(calls[0].key, "POST /session/ses_1/prompt_async?directory=%2Frepo%2Fpebblecode")
assert.strictEqual(calls[0].body.parts[0].type, "text")
assert.match(calls[0].body.parts[0].text, /sent from the user's Pebble watch/)
assert.match(calls[0].body.parts[0].text, /last five sentences/)
assert.ok(sentMessages.some((message) => message.cmd === 5))

console.log("bridge tests passed")
