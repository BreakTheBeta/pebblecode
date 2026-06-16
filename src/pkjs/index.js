var KEY_CMD = "cmd";
var KEY_INDEX = "index";
var KEY_TOTAL = "total";
var KEY_SESSION_ID = "session_id";
var KEY_TITLE = "title";
var KEY_DIRECTORY = "directory";
var KEY_AGENT = "agent";
var KEY_STATUS = "status";
var KEY_SUMMARY = "summary";
var KEY_CONTEXT = "context";
var KEY_PROMPT = "prompt";
var KEY_ERROR = "error";
var KEY_REQUEST_ID = "request_id";
var KEY_REQUEST_KIND = "request_kind";

var CMD_REFRESH = 1;
var CMD_SESSION_ITEM = 2;
var CMD_SESSION_END = 3;
var CMD_DETAIL = 4;
var CMD_PROMPT = 5;
var CMD_ERROR = 6;
var CMD_CONTEXT = 7;
var CMD_STATUS = 8;

var MAX_SESSIONS = 20;
var SUMMARY_LIMIT = 190;
var CONTEXT_LIMIT = 1200;
var ENRICH_CONCURRENCY = 4;
var BUILD_LABEL = "v0.1.2";
var DEFAULT_BASE_URL = "";
var DEFAULT_USERNAME = "opencode";
var DEFAULT_PASSWORD = "";
var DEFAULT_SETTINGS = {
  baseUrl: DEFAULT_BASE_URL,
  username: DEFAULT_USERNAME,
  password: DEFAULT_PASSWORD
};

var appMessageQueue = [];
var appMessageBusy = false;
var pendingBySession = {};
var runtimeStatusBySession = {};
var cachedSessions = {};

function settings() {
  migrateSettings();
  var raw = localStorage.getItem("opencode_settings");
  if (!raw) {
    return copySettings(DEFAULT_SETTINGS);
  }
  try {
    var parsed = JSON.parse(raw);
    return {
      baseUrl: normalizeBaseUrl(parsed.baseUrl),
      username: trim(parsed.username || DEFAULT_USERNAME),
      password: parsed.password || DEFAULT_PASSWORD
    };
  } catch (e) {
    return copySettings(DEFAULT_SETTINGS);
  }
}

function migrateSettings() {
  if (localStorage.getItem("opencode_build_label") === BUILD_LABEL) {
    return;
  }
  var raw = localStorage.getItem("opencode_settings");
  var shouldReset = !raw;
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      var baseUrl = trim(parsed.baseUrl || "");
      shouldReset = !baseUrl || /^https?:\/\/wills-macbook-pro-5(?::4096)?\/?$/i.test(baseUrl);
    } catch (e) {
      shouldReset = true;
    }
  }
  localStorage.setItem("opencode_build_label", BUILD_LABEL);
  if (shouldReset) {
    localStorage.setItem("opencode_settings", JSON.stringify(DEFAULT_SETTINGS));
  }
}

function copySettings(source) {
  return {
    baseUrl: source.baseUrl,
    username: source.username,
    password: source.password
  };
}

function saveSettings(next) {
  localStorage.setItem("opencode_settings", JSON.stringify({
    baseUrl: normalizeBaseUrl(next.baseUrl),
    username: trim(next.username || DEFAULT_USERNAME),
    password: next.password || DEFAULT_PASSWORD
  }));
}

function trim(value) {
  return String(value || "").replace(/^\s+|\s+$/g, "");
}

function normalizeBaseUrl(value) {
  var baseUrl = trim(value || DEFAULT_BASE_URL);
  if (/^https?:\/\/wills-macbook-pro-5(?::4096)?\/?$/i.test(baseUrl)) {
    return DEFAULT_BASE_URL;
  }
  return baseUrl.replace(/\/+$/, "");
}

function compact(value, limit) {
  value = String(value || "").replace(/\s+/g, " ");
  if (value.length <= limit) {
    return value;
  }
  return value.slice(0, limit - 1) + "...";
}

function compactTail(value, limit) {
  value = String(value || "").replace(/\s+/g, " ");
  if (value.length <= limit) {
    return value;
  }
  if (limit <= 3) {
    return value.slice(value.length - limit);
  }
  return "..." + value.slice(value.length - limit + 3);
}

function responseList(response) {
  if (response && response.data && response.data.length !== undefined) {
    return response.data;
  }
  if (response && response.length !== undefined) {
    return response;
  }
  return [];
}

function fiveSentences(value) {
  value = String(value || "").replace(/\s+/g, " ");
  var parts = value.match(/[^.!?]+[.!?]+|[^.!?]+$/g);
  if (!parts || parts.length <= 5) {
    return value;
  }
  return parts.slice(parts.length - 5).join(" ").replace(/^\s+|\s+$/g, "");
}

function fileName(path) {
  path = String(path || "");
  var parts = path.split("/");
  return parts[parts.length - 1] || path || "project";
}

function sessionDirectory(session) {
  return (session && session.fullDirectory) || (session && session.location && (session.location.directory || session.location.path)) || (session && session.directory) || "";
}

function withDirectory(path, directory) {
  if (!directory) {
    return path;
  }
  return path + (path.indexOf("?") === -1 ? "?" : "&") + "directory=" + encodeURIComponent(directory);
}

function authHeader(config) {
  if (!config.password) {
    return null;
  }
  return "Basic " + base64((config.username || "opencode") + ":" + config.password);
}

function base64(input) {
  var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var output = "";
  var i = 0;
  input = unescape(encodeURIComponent(input));
  while (i < input.length) {
    var c1 = input.charCodeAt(i++);
    var c2 = input.charCodeAt(i++);
    var c3 = input.charCodeAt(i++);
    output += chars.charAt(c1 >> 2);
    output += chars.charAt(((c1 & 3) << 4) | (c2 >> 4));
    output += isNaN(c2) ? "=" : chars.charAt(((c2 & 15) << 2) | (c3 >> 6));
    output += isNaN(c3) ? "=" : chars.charAt(c3 & 63);
  }
  return output;
}

function api(path, method, body, callback) {
  var config = settings();
  if (!config.baseUrl) {
    callback(new Error("Configure remote URL"));
    return;
  }

  var baseUrl = config.baseUrl.replace(/\/+$/, "");
  var request = new XMLHttpRequest();
  var done = false;
  function finish(error, response) {
    if (done) {
      return;
    }
    done = true;
    callback(error, response);
  }
  request.onreadystatechange = function() {
    if (request.readyState !== 4) {
      return;
    }
    if (request.status < 200 || request.status >= 300) {
      var httpError = new Error("HTTP " + request.status);
      httpError.status = request.status;
      finish(httpError);
      return;
    }
    if (!request.responseText) {
      finish(null, {});
      return;
    }
    try {
      finish(null, JSON.parse(request.responseText));
    } catch (e) {
      finish(new Error("Bad JSON"));
    }
  };
  request.onerror = function() {
    finish(new Error("Network error"));
  };
  request.ontimeout = function() {
    finish(new Error("Network timeout"));
  };
  var requestMethod = method || "GET";
  var requestPath = requestMethod === "GET" && !body ? cacheBust(path) : path;
  request.open(requestMethod, baseUrl + requestPath, true);
  request.timeout = 15000;
  request.setRequestHeader("Accept", "application/json");
  var authorization = authHeader(config);
  if (authorization) {
    request.setRequestHeader("Authorization", authorization);
  }
  if (body) {
    request.setRequestHeader("Content-Type", "application/json");
    request.send(JSON.stringify(body));
  } else {
    request.send();
  }
}

function cacheBust(path) {
  return path + (path.indexOf("?") === -1 ? "?" : "&") + "_oc=" + Date.now();
}

function apiFallback(requests, callback) {
  function attempt(index, lastError) {
    if (index >= requests.length) {
      callback(lastError || new Error("No API route matched"));
      return;
    }

    var request = requests[index];
    api(request.path, request.method || "GET", request.body || null, function(error, response) {
      if (error && (error.status === 404 || error.status === 405 || error.status === 400)) {
        attempt(index + 1, error);
        return;
      }
      callback(error, response);
    });
  }

  attempt(0, null);
}

function send(message) {
  appMessageQueue.push(message);
  flushMessages();
}

function flushMessages() {
  if (appMessageBusy || appMessageQueue.length === 0) {
    return;
  }
  appMessageBusy = true;
  Pebble.sendAppMessage(appMessageQueue.shift(), function() {
    appMessageBusy = false;
    flushMessages();
  }, function() {
    appMessageBusy = false;
    setTimeout(flushMessages, 250);
  });
}

function sendError(message) {
  send(makeMessage(CMD_ERROR, {
    error: compact(message && message.message ? message.message : message, 110)
  }));
}

function sendStatus(message) {
  send(makeMessage(CMD_STATUS, {
    status: compact(message, 56)
  }));
}

function makeMessage(command, fields) {
  var message = {};
  message[KEY_CMD] = command;
  fields = fields || {};
  if (fields.index !== undefined) message[KEY_INDEX] = fields.index;
  if (fields.total !== undefined) message[KEY_TOTAL] = fields.total;
  if (fields.id !== undefined) message[KEY_SESSION_ID] = fields.id;
  if (fields.title !== undefined) message[KEY_TITLE] = fields.title;
  if (fields.directory !== undefined) message[KEY_DIRECTORY] = fields.directory;
  if (fields.agent !== undefined) message[KEY_AGENT] = fields.agent;
  if (fields.status !== undefined) message[KEY_STATUS] = fields.status;
  if (fields.summary !== undefined) message[KEY_SUMMARY] = fields.summary;
  if (fields.context !== undefined) message[KEY_CONTEXT] = fields.context;
  if (fields.prompt !== undefined) message[KEY_PROMPT] = fields.prompt;
  if (fields.error !== undefined) message[KEY_ERROR] = fields.error;
  if (fields.requestId !== undefined) message[KEY_REQUEST_ID] = fields.requestId;
  if (fields.requestKind !== undefined) message[KEY_REQUEST_KIND] = fields.requestKind;
  return message;
}

function refreshSessions() {
  pendingBySession = {};
  runtimeStatusBySession = {};
  sendStatus(BUILD_LABEL + " " + urlHost(settings().baseUrl));
  listSessions(function(error, sessions, source, diagnostic) {
    if (error) {
      sendError(error);
      return;
    }

    sessions = sessions.slice(0, MAX_SESSIONS);
    sendStatus(sessionCountStatus(sessions.length, source));
    if (sessions.length === 0) {
      cachedSessions = {};
      send(makeMessage(CMD_SESSION_END, { total: 0 }));
      if (diagnostic) {
        sendStatus(diagnostic);
      }
      return;
    }

    if (Object.keys(cachedSessions).length === 0) {
      sendSessionItems(sessions.map(function(session) {
        return toQuickItem(session);
      }));
    } else {
      send(makeMessage(CMD_SESSION_END, { total: sessions.length }));
    }

    loadRuntimeStatusForSessions(sessions, function() {
      loadPendingForSessions(sessions, function() {
        loadSessionSummaries(sessions, 0, function(items) {
          sendSessionItems(items);
        });
      });
    });
  });
}

function sessionCountStatus(count, source) {
  return "Found " + count + " session" + (count === 1 ? "" : "s") + (source ? " via " + source : "");
}

function listSessions(callback) {
  var requests = [
    { path: "/api/session?limit=" + MAX_SESSIONS, source: "api" },
    { path: "/experimental/session?limit=" + MAX_SESSIONS, source: "exp" },
  ];
  var lastError = null;
  var best = [];
  var bestSource = "";
  var sawSuccess = false;
  var diagnostic = [];

  function attempt(index) {
    if (index >= requests.length) {
      if (best.length > 0 || sawSuccess || !lastError) {
        callback(null, best, bestSource, diagnostic.join(" "));
        return;
      }
      callback(lastError);
      return;
    }

    api(requests[index].path, "GET", null, function(error, response) {
      if (error) {
        lastError = error;
        diagnostic.push(requests[index].source + " err" + (error.status ? " " + error.status : ""));
        attempt(index + 1);
        return;
      }

      sawSuccess = true;
      var list = responseList(response).slice(0, MAX_SESSIONS);
      diagnostic.push(requests[index].source + " " + list.length);
      if (list.length > 0) {
        callback(null, list, requests[index].source, diagnostic.join(" "));
        return;
      }

      if (best.length === 0) {
        best = list;
        bestSource = requests[index].source;
      }
      attempt(index + 1);
    });
  }

  attempt(0);
}

function urlHost(url) {
  return String(url || "").replace(/^https?:\/\//i, "").replace(/\/.*$/, "") || "no URL";
}

function eachLimit(items, limit, worker, done) {
  if (items.length === 0) {
    done();
    return;
  }

  var next = 0;
  var running = 0;
  var finished = 0;

  function pump() {
    while (running < limit && next < items.length) {
      var index = next++;
      running++;
      worker(items[index], index, function() {
        running--;
        finished++;
        if (finished >= items.length) {
          done();
          return;
        }
        pump();
      });
    }
  }

  pump();
}

function sendSessionItems(items) {
  cachedSessions = {};
  for (var i = 0; i < items.length; i++) {
    cachedSessions[items[i].id] = items[i];
    send(makeMessage(CMD_SESSION_ITEM, itemFields(items[i], i, items.length)));
  }
  send(makeMessage(CMD_SESSION_END, { total: items.length }));
}

function loadRuntimeStatusForSessions(sessions, callback) {
  runtimeStatusBySession = {};
  var directories = {};
  for (var i = 0; i < sessions.length; i++) {
    directories[sessionDirectory(sessions[i])] = true;
  }
  var list = Object.keys(directories);
  loadRuntimeStatusDirectories(list, callback);
}

function loadRuntimeStatusDirectories(directories, callback) {
  eachLimit(directories, ENRICH_CONCURRENCY, function(directory, index, next) {
    void index;
    apiFallback([
      { path: withDirectory("/session/status", directory) },
      { path: withDirectory("/api/session/status", directory) },
    ], function(error, response) {
      if (!error && response) {
        for (var sessionId in response) {
          if (response.hasOwnProperty(sessionId)) {
            runtimeStatusBySession[sessionId] = response[sessionId];
          }
        }
      }
      next();
    });
  }, callback);
}

function loadPendingForSessions(sessions, callback) {
  pendingBySession = {};
  var directories = {};
  for (var i = 0; i < sessions.length; i++) {
    directories[sessionDirectory(sessions[i])] = true;
  }
  var list = Object.keys(directories);
  loadPendingDirectories(list, callback);
}

function loadPendingDirectories(directories, callback) {
  eachLimit(directories, ENRICH_CONCURRENCY, function(directory, index, next) {
    void index;
    loadPending(directory, next);
  }, callback);
}

function loadPending(directory, callback) {
  apiFallback([
    { path: withDirectory("/permission", directory) },
    { path: withDirectory("/api/permission", directory) },
    { path: withDirectory("/api/permission/request", directory) },
  ], function(permissionError, permissionResponse) {
    var permissions = permissionError ? [] : responseList(permissionResponse);
    for (var i = 0; i < permissions.length; i++) {
      rememberPending(permissions[i].sessionID, "permission", permissions[i]);
    }
    apiFallback([
      { path: withDirectory("/question", directory) },
      { path: withDirectory("/api/question", directory) },
      { path: withDirectory("/api/question/request", directory) },
    ], function(questionError, questionResponse) {
      var questions = questionError ? [] : responseList(questionResponse);
      for (var j = 0; j < questions.length; j++) {
        rememberPending(questions[j].sessionID, "question", questions[j]);
      }
      callback();
    });
  });
}

function rememberPending(sessionId, kind, request) {
  if (!sessionId) {
    return;
  }
  pendingBySession[sessionId] = {
    kind: kind,
    request: request,
    requestId: request.id
  };
}

function loadSessionSummaries(sessions, index, done) {
  void index;
  var items = new Array(sessions.length);
  eachLimit(sessions, ENRICH_CONCURRENCY, function(session, itemIndex, next) {
    loadSessionItem(session, function(item) {
      items[itemIndex] = item;
      next();
    });
  }, function() {
    done(items);
  });
}

function loadSessionItem(session, callback) {
  loadMessages(session.id, 8, sessionDirectory(session), function(error, response) {
    var messages = error ? [] : responseList(response);
    callback(toItem(session, messages));
  });
}

function loadMessages(sessionId, limit, directory, callback) {
  apiFallback([
    { path: withDirectory("/session/" + encodeURIComponent(sessionId) + "/message?limit=" + limit, directory) },
    { path: withDirectory("/api/session/" + encodeURIComponent(sessionId) + "/message?limit=" + limit, directory) },
  ], callback);
}

function toQuickItem(session) {
  var directory = sessionDirectory(session);
  var title = session.title || fileName(directory) || "Untitled";
  return {
    id: session.id,
    title: compact(title, 58),
    directory: compact(directory, 42),
    fullDirectory: directory,
    agent: compact(session.agent || "agent", 20),
    status: "Idle",
    summary: "Select for latest summary.",
    requestId: "",
    requestKind: ""
  };
}

function toItem(session, messages) {
  var pending = pendingBySession[session.id];
  var runtimeStatus = runtimeStatusBySession[session.id];
  var status = pending ? "Needs input" : (statusFromRuntimeStatus(runtimeStatus) || statusFromMessages(messages));
  var summary = pending ? pendingSummary(pending) : summaryFromMessages(messages);
  if (!pending && runtimeStatus && summary === "No messages yet.") {
    summary = summaryFromRuntimeStatus(runtimeStatus);
  }
  var directory = sessionDirectory(session);
  var title = session.title || fileName(directory) || "Untitled";

  return {
    id: session.id,
    title: compact(title, 58),
    directory: compact(directory, 42),
    fullDirectory: directory,
    agent: compact(session.agent || "agent", 20),
    status: status,
    summary: summary,
    requestId: pending ? pending.requestId : "",
    requestKind: pending ? pending.kind : ""
  };
}

function statusFromRuntimeStatus(status) {
  if (!status) {
    return "";
  }
  if (status.type === "busy" || status.type === "retry") {
    return "Running";
  }
  return "";
}

function summaryFromRuntimeStatus(status) {
  if (!status) {
    return "No messages yet.";
  }
  if (status.type === "retry" && status.message) {
    return compact("Retrying: " + status.message, SUMMARY_LIMIT);
  }
  if (status.type === "busy") {
    return "Agent is running.";
  }
  return "No messages yet.";
}


function pendingSummary(pending) {
  var request = pending.request || {};
  if (pending.kind === "permission") {
    var resources = (request.resources || request.patterns || request.always || []).join(", ");
    var action = request.action || request.permission || "permission";
    var tool = request.tool && request.tool.callID ? " for tool " + request.tool.callID : "";
    return compact("Needs permission: " + action + tool + (resources ? " on " + resources : "") + ". Say yes, always, or no.", SUMMARY_LIMIT);
  }

  var questions = request.questions || [];
  if (questions.length === 0) {
    return "Needs an answer. Select and dictate a reply.";
  }

  var first = questions[0];
  var options = (first.options || []).map(function(option) {
    return option.label;
  }).join(", ");
  var prefix = questions.length > 1 ? questions.length + " questions. First: " : "Question: ";
  var suffix = options ? " Options: " + options + "." : "";
  if (questions.length > 1) {
    suffix += " Separate answers with semicolons.";
  }
  return compact(prefix + first.question + suffix, SUMMARY_LIMIT);
}

function statusFromMessages(messages) {
  var sorted = latestFirst(messages);
  if (sorted.length > 0 && isUserMessage(sorted[0])) {
    return "Running";
  }
  for (var i = 0; i < sorted.length; i++) {
    var message = sorted[i];
    var info = messageInfo(message);
    if (info.role === "assistant" || message.type === "assistant") {
      if (messageError(message)) {
        return "Error";
      }
      if (!messageFinished(message)) {
        return "Running";
      }
      if (hasActiveTool(message)) {
        return "Running";
      }
      return "Done";
    }
  }
  return "Idle";
}

function hasActiveTool(message) {
  var content = messageContent(message);
  for (var i = 0; i < content.length; i++) {
    if (content[i].type === "tool" && content[i].state) {
      var status = content[i].state.status;
      if (status === "pending" || status === "running") {
        return true;
      }
    }
  }
  return false;
}

function summaryFromMessages(messages) {
  var sorted = latestFirst(messages);
  for (var i = 0; i < sorted.length; i++) {
    var message = sorted[i];
    var info = messageInfo(message);
    if (info.role === "assistant" || message.type === "assistant") {
      var text = assistantText(message);
      if (text) {
        return compactTail(fiveSentences(text), SUMMARY_LIMIT);
      }
      if (messageError(message)) {
        return compact(messageError(message).message || "Assistant reported an error.", SUMMARY_LIMIT);
      }
    }
  }
  for (var j = 0; j < sorted.length; j++) {
    if (isUserMessage(sorted[j])) {
      var userText = userMessageText(sorted[j]);
      if (userText) {
        return compact("Last prompt: " + userText, SUMMARY_LIMIT);
      }
    }
  }
  return "No messages yet.";
}

function latestFirst(messages) {
  return messages.slice().sort(function(a, b) {
    return messageTime(b) - messageTime(a);
  });
}

function oldestFirst(messages) {
  return messages.slice().sort(function(a, b) {
    return messageTime(a) - messageTime(b);
  });
}

function messageTime(message) {
  var info = messageInfo(message);
  var time = message.time || info.time || {};
  return numericTime(time.updated) || numericTime(time.completed) || numericTime(time.created) || 0;
}

function numericTime(value) {
  if (!value) {
    return 0;
  }
  if (typeof value === "number") {
    return value;
  }
  var parsed = Date.parse(value);
  return isNaN(parsed) ? 0 : parsed;
}

function assistantText(message) {
  var content = messageContent(message);
  var chunks = [];
  for (var i = 0; i < content.length; i++) {
    if (content[i].type === "text" && content[i].text) {
      chunks.push(content[i].text);
    }
  }
  return chunks.join(" ");
}

function messageInfo(message) {
  return message.info || message;
}

function messageContent(message) {
  return message.content || message.parts || [];
}

function messageError(message) {
  var info = messageInfo(message);
  return message.error || info.error;
}

function messageFinished(message) {
  var info = messageInfo(message);
  var time = message.time || info.time || {};
  return Boolean(time.completed || message.finish || info.finish);
}

function isUserMessage(message) {
  var info = messageInfo(message);
  return message.type === "user" || info.role === "user";
}

function userMessageText(message) {
  if (message.text) {
    return message.text;
  }
  var content = messageContent(message);
  var chunks = [];
  for (var i = 0; i < content.length; i++) {
    if (content[i].type === "text" && content[i].text) {
      chunks.push(content[i].text);
    }
  }
  return chunks.join(" ");
}

function itemFields(item, index, total) {
  return {
    index: index,
    total: total,
    id: item.id,
    title: item.title,
    directory: item.directory,
    agent: item.agent,
    status: item.status,
    summary: item.summary,
    requestId: item.requestId,
    requestKind: item.requestKind
  };
}

function detail(sessionId, index) {
  var session = cachedSessions[sessionId] || { id: sessionId };
  var directory = sessionDirectory(session);
  loadRuntimeStatusDirectories([directory], function() {
    loadPending(directory, function() {
      loadMessages(sessionId, 10, directory, function(error, response) {
        if (error) {
          sendError(error);
          return;
        }
        var item = toItem(session, responseList(response));
        cachedSessions[sessionId] = item;
        send(makeMessage(CMD_DETAIL, itemFields(item, index, 1)));
      });
    });
  });
}

function context(sessionId, index) {
  var session = cachedSessions[sessionId] || { id: sessionId };
  loadMessages(sessionId, 20, sessionDirectory(session), function(error, response) {
    if (error) {
      sendError(error);
      return;
    }
    var messages = oldestFirst(responseList(response));
    send(makeMessage(CMD_CONTEXT, {
      index: index,
      id: sessionId,
      context: compactTail(contextFromMessages(messages), CONTEXT_LIMIT)
    }));
  });
}

function contextFromMessages(messages) {
  var lines = [];
  for (var i = 0; i < messages.length; i++) {
    var message = messages[i];
    if (isUserMessage(message)) {
      var userText = userMessageText(message);
      if (userText) {
        lines.push("You: " + userText);
      }
    } else if (message.type === "assistant" || messageInfo(message).role === "assistant") {
      var text = assistantText(message);
      if (text) {
        lines.push("Agent: " + text);
      } else if (messageError(message)) {
        lines.push("Error: " + (messageError(message).message || "unknown"));
      }
    } else if (message.type === "system" && message.text) {
      lines.push("System: " + message.text);
    } else if (message.type === "synthetic" && message.text) {
      lines.push("Note: " + message.text);
    }
  }
  return lines.join("\n\n") || "No context yet.";
}

function submitResponse(message) {
  var sessionId = message[KEY_SESSION_ID];
  var text = trim(message[KEY_PROMPT]);
  var requestId = message[KEY_REQUEST_ID];
  var requestKind = message[KEY_REQUEST_KIND];
  var pending = pendingBySession[sessionId];
  if (pending) {
    requestId = requestId || pending.requestId;
    requestKind = requestKind || pending.kind;
  }

  if (!sessionId || !text) {
    sendError("No reply text");
    return;
  }

  if ((requestKind === "permission" || (pending && pending.kind === "permission")) && requestId) {
    replyPermission(sessionId, requestId, text, function(done) {
      if (done) {
        send(makeMessage(CMD_PROMPT, {}));
        return;
      }
      promptSession(sessionId, text);
    });
    return;
  }

  if ((requestKind === "question" || (pending && pending.kind === "question")) && requestId) {
    replyQuestion(sessionId, requestId, text, pending ? pending.request : null);
    return;
  }

  promptSession(sessionId, text);
}

function replyPermission(sessionId, requestId, text, callback) {
  var normalized = text.toLowerCase();
  var directory = sessionDirectory(cachedSessions[sessionId]);
  var reply = null;
  if (/^(yes|yep|approve|allow|ok|okay|once|sure)\b/.test(normalized)) {
    reply = "once";
  } else if (/^(always|forever)\b/.test(normalized)) {
    reply = "always";
  } else if (/^(no|deny|reject|stop|cancel)\b/.test(normalized)) {
    reply = "reject";
  }

  if (!reply) {
    callback(false);
    return;
  }

  apiFallback([
    {
      path: withDirectory("/permission/" + encodeURIComponent(requestId) + "/reply", directory),
      method: "POST",
      body: { reply: reply, message: text },
    },
    {
      path: withDirectory("/api/permission/" + encodeURIComponent(requestId) + "/reply", directory),
      method: "POST",
      body: { reply: reply, message: text },
    },
    {
      path: withDirectory("/api/session/" + encodeURIComponent(sessionId) + "/permission/" + encodeURIComponent(requestId) + "/reply", directory),
      method: "POST",
      body: { response: reply },
    },
  ], function(error) {
    if (error) {
      sendError(error);
      callback(true);
      return;
    }
    callback(true);
  });
}

function replyQuestion(sessionId, requestId, text, request) {
  var directory = sessionDirectory(cachedSessions[sessionId]);
  var answers = buildQuestionAnswers(request, text);
  if (!answers) {
    sendError("Say an option, or use semicolons for multiple questions");
    return;
  }

  apiFallback([
    {
      path: withDirectory("/question/" + encodeURIComponent(requestId) + "/reply", directory),
      method: "POST",
      body: { answers: answers },
    },
    {
      path: withDirectory("/api/question/" + encodeURIComponent(requestId) + "/reply", directory),
      method: "POST",
      body: { answers: answers },
    },
    {
      path: withDirectory("/api/session/" + encodeURIComponent(sessionId) + "/question/" + encodeURIComponent(requestId) + "/reply", directory),
      method: "POST",
      body: { answers: answers },
    },
  ], function(error) {
    if (error) {
      sendError(error);
      return;
    }
    send(makeMessage(CMD_PROMPT, {}));
  });
}

function buildQuestionAnswers(request, text) {
  if (!request || !request.questions || request.questions.length === 0) {
    return [[text]];
  }

  var questions = request.questions;
  var parts = questions.length > 1 ? text.split(/\s*;\s*/g) : [text];
  if (questions.length > 1 && parts.length < questions.length) {
    return null;
  }

  var answers = [];
  for (var i = 0; i < questions.length; i++) {
    var answer = buildSingleQuestionAnswer(questions[i], trim(parts[i] || ""));
    if (!answer) {
      return null;
    }
    answers.push(answer);
  }
  return answers;
}

function buildSingleQuestionAnswer(question, text) {
  var options = question.options || [];
  if (question.multiple) {
    var labels = matchMultipleOptions(options, text);
    if (labels.length > 0) {
      return labels;
    }
    return question.custom === false ? null : [text];
  }

  var label = matchSingleOption(options, text);
  if (label) {
    return [label];
  }
  return question.custom === false ? null : [text];
}

function matchSingleOption(options, text) {
  var normalized = normalize(text);
  for (var i = 0; i < options.length; i++) {
    var label = options[i].label || "";
    var option = normalize(label);
    if (normalized === option || normalized.indexOf(option) === 0 || option.indexOf(normalized) === 0) {
      return label;
    }
  }
  return null;
}

function matchMultipleOptions(options, text) {
  var normalized = normalize(text);
  var labels = [];
  for (var i = 0; i < options.length; i++) {
    var label = options[i].label || "";
    var option = normalize(label);
    if (normalized === option || normalized.indexOf(option) !== -1) {
      labels.push(label);
    }
  }
  return labels;
}

function normalize(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/^\s+|\s+$/g, "");
}

function promptSession(sessionId, text) {
  var instruction = "This message was sent from the user's Pebble watch. The user can open the full response, but they will mostly read the ending on the watch. End your reply with the last five sentences as a useful Pebble summary of what you did and what, if anything, you need from the user.";
  var prompt = text + "\n\n" + instruction;
  var directory = sessionDirectory(cachedSessions[sessionId]);
  apiFallback([
    {
      path: withDirectory("/session/" + encodeURIComponent(sessionId) + "/prompt_async", directory),
      method: "POST",
      body: { parts: [{ type: "text", text: prompt }] },
    },
    {
      path: withDirectory("/api/session/" + encodeURIComponent(sessionId) + "/prompt_async", directory),
      method: "POST",
      body: { parts: [{ type: "text", text: prompt }] },
    },
    {
      path: withDirectory("/session/" + encodeURIComponent(sessionId) + "/message", directory),
      method: "POST",
      body: { parts: [{ type: "text", text: prompt }] },
    },
    {
      path: withDirectory("/api/session/" + encodeURIComponent(sessionId) + "/message", directory),
      method: "POST",
      body: { parts: [{ type: "text", text: prompt }] },
    },
    {
      path: withDirectory("/api/session/" + encodeURIComponent(sessionId) + "/prompt", directory),
      method: "POST",
      body: {
        prompt: { text: prompt },
        delivery: "queue",
        resume: true,
      },
    },
  ], function(error) {
    if (error) {
      sendError(error);
      return;
    }
    send(makeMessage(CMD_PROMPT, {}));
  });
}

function configurationHtml() {
  var current = settings();
  return [
    "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>",
    "<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;margin:20px;background:#f7f7f2;color:#111}",
    "label{display:block;margin:16px 0 6px;font-weight:600}input{box-sizing:border-box;width:100%;font-size:16px;padding:10px;border:1px solid #999;border-radius:6px}",
    "button{margin-top:18px;width:100%;font-size:17px;padding:12px;border:0;border-radius:6px;background:#111;color:white}</style></head><body>",
    "<h2>opencode Pebble</h2>",
    "<label>Base URL</label><input id='baseUrl' placeholder='http://100.x.y.z:4096' value='", htmlEscape(current.baseUrl), "'>",
    "<label>Username</label><input id='username' value='", htmlEscape(current.username), "'>",
    "<label>Password</label><input id='password' type='password' value='", htmlEscape(current.password), "'>",
    "<button onclick='save()'>Save</button>",
    "<script>function save(){var data={baseUrl:document.getElementById('baseUrl').value,username:document.getElementById('username').value,password:document.getElementById('password').value};",
    "location.href='pebblejs://close#'+encodeURIComponent(JSON.stringify(data));}</script></body></html>"
  ].join("");
}

function htmlEscape(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

Pebble.addEventListener("ready", function() {
  refreshSessions();
});

Pebble.addEventListener("appmessage", function(event) {
  var message = event.payload || {};
  var command = message[KEY_CMD];
  if (command === CMD_REFRESH) {
    refreshSessions();
  } else if (command === CMD_DETAIL) {
    detail(message[KEY_SESSION_ID], message[KEY_INDEX] || 0);
  } else if (command === CMD_CONTEXT) {
    context(message[KEY_SESSION_ID], message[KEY_INDEX] || 0);
  } else if (command === CMD_PROMPT) {
    submitResponse(message);
  }
});

Pebble.addEventListener("showConfiguration", function() {
  Pebble.openURL("data:text/html," + encodeURIComponent(configurationHtml()));
});

Pebble.addEventListener("webviewclosed", function(event) {
  if (!event || !event.response) {
    return;
  }
  try {
    saveSettings(JSON.parse(decodeURIComponent(event.response)));
    refreshSessions();
  } catch (e) {
    sendError("Settings not saved");
  }
});
