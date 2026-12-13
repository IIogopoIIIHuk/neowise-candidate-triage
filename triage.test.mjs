import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const port = 18765;
const base = `http://127.0.0.1:${port}`;
let child;

async function waitForServer() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(`${base}/`);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("Сервер не запустился");
}

before(async () => {
  child = spawn(process.execPath, ["server.mjs"], {
    cwd: dirname(fileURLToPath(import.meta.url)),
    env: { ...process.env, PORT: String(port) },
    stdio: "ignore",
  });
  await waitForServer();
});

after(async () => {
  child.kill();
  await once(child, "exit");
});

async function post(body, { raw = false } = {}) {
  const response = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test("пустой текст, пробелы и битый JSON отклоняются без разбора", async () => {
  const cases = [
    { text: "" },
    { text: "   \n\t  " },
    {},
    { text: null },
    { text: 12 },
  ];
  for (const item of cases) {
    const result = await post(item);
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { status: "invalid_input" });
  }

  const broken = await post("{", { raw: true });
  assert.equal(broken.status, 400);
  assert.deepEqual(broken.body, { status: "invalid_input" });
});

test("пробелы по краям не запускают модель, обычный текст разбирается", async () => {
  const started = Date.now();
  const blank = await post({ text: " \n\t " });
  assert.equal(blank.status, 400);
  assert.deepEqual(blank.body, { status: "invalid_input" });
  assert.ok(Date.now() - started < 200);

  const padded = await post({ text: "  \nГде доставка?\n  " });
  assert.equal(padded.status, 200);
  assert.equal(padded.body.status, "ready");
  assert.equal(padded.body.topic, "delivery");
  assert.ok(padded.body.draft.trim());
});

test("обычная заявка получает тему и непустой черновик", async () => {
  const delivery = await post({ text: "Где моя доставка?" });
  assert.equal(delivery.status, 200);
  assert.equal(delivery.body.status, "ready");
  assert.equal(delivery.body.topic, "delivery");
  assert.equal(typeof delivery.body.draft, "string");
  assert.ok(delivery.body.draft.trim());

  const pricing = await post({ text: "Какая стоимость доставки?" });
  assert.equal(pricing.body.topic, "pricing");

  const other = await post({ text: "Хочу уточнить детали заказа" });
  assert.equal(other.body.status, "ready");
  assert.equal(other.body.topic, "other");
  assert.ok(other.body.draft.trim());
});

test("таймаут имитатора уходит в ручной разбор и не зависает", async () => {
  const started = Date.now();
  const result = await post({ text: "Проверьте заявку [timeout]" });
  const elapsed = Date.now() - started;
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { status: "manual_review", topic: null, draft: null });
  assert.ok(elapsed < 1000, `ожидание ${elapsed} мс, лимит модели 300 мс`);
});

test("ошибка, битый JSON, неизвестная тема и пустой черновик очищают ответ", async () => {
  const tags = ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"];
  for (const tag of tags) {
    const result = await post({ text: `заявка ${tag}` });
    assert.equal(result.status, 200, tag);
    assert.deepEqual(result.body, { status: "manual_review", topic: null, draft: null });
  }
});

test("после успешного черновика сбой не возвращает старый текст", async () => {
  const ready = await post({ text: "Когда будет доставка заказа?" });
  assert.equal(ready.body.status, "ready");
  assert.equal(ready.body.topic, "delivery");
  assert.ok(ready.body.draft.trim());

  const failed = await post({ text: "доставка [empty-draft]" });
  assert.deepEqual(failed.body, { status: "manual_review", topic: null, draft: null });
  assert.notEqual(failed.body.draft, ready.body.draft);
});

test("параллельные запросы не смешивают результат", async () => {
  const [slow, fast] = await Promise.all([
    post({ text: "заявка [timeout]" }),
    post({ text: "Нужна цена на тариф" }),
  ]);
  assert.deepEqual(slow.body, { status: "manual_review", topic: null, draft: null });
  assert.equal(fast.body.status, "ready");
  assert.equal(fast.body.topic, "pricing");
  assert.ok(fast.body.draft.trim());
});
