import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { classify } from "./mock-ai.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const MODEL_TIMEOUT_MS = 300;
const TOPICS = new Set(["delivery", "pricing", "other"]);

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function manualReview(response) {
  return json(response, 200, { status: "manual_review", topic: null, draft: null });
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function parseInput(raw) {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof body?.text !== "string") return null;
  const text = body.text.trim();
  return text || null;
}

function parseModel(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const draft = typeof data?.draft === "string" ? data.draft.trim() : "";
  if (!TOPICS.has(data?.topic) || !draft) return null;
  return { topic: data.topic, draft };
}

async function handleTriage(request, response) {
  const text = parseInput(await readBody(request));
  if (!text) return json(response, 400, { status: "invalid_input" });

  try {
    const raw = await classify(text, { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
    const result = parseModel(raw);
    if (!result) return manualReview(response);
    return json(response, 200, { status: "ready", ...result });
  } catch {
    return manualReview(response);
  }
}

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(html);
    return;
  }
  if (request.method !== "POST" || request.url !== "/api/triage") {
    return json(response, 404, { status: "not_found" });
  }
  try {
    await handleTriage(request, response);
  } catch {
    if (!response.headersSent) json(response, 500, { status: "server_error" });
  }
}).listen(PORT, "127.0.0.1");
