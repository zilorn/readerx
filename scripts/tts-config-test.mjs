import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as solid from "../node_modules/solid-js/dist/solid.js";

// 听书多配置：旧版单份自定义源迁移、配置 id 稳定、缓存指纹只认配置 id。
const stored = {
  engine: "http",
  voice: "voice-test",
  rate: 1.5,
  httpMethod: "POST",
  httpUrl: "https://tts.example.com/v1?text={$TEXT}",
  httpBody: '{"text":"{$TEXT}"}',
};
const writes = [];
const modules = new Map();
const mocks = {
  "solid-js": solid,
  "@tauri-apps/api/core": { isTauri: () => false },
  "@tauri-apps/plugin-http": {},
  "./backend": {
    readState: async () => stored,
    writeState: async (key, value) => { writes.push({ key, value: structuredClone(value) }); },
  },
  "./audioCache": {},
  "./errorReport": { describeError: String },
  "./i18n": { t: (key) => key },
  "./logger": { createLogger: () => ({ debug() {}, warn() {} }) },
};

function load(name) {
  if (mocks[name]) return mocks[name];
  if (modules.has(name)) return modules.get(name);
  const source = readFileSync(new URL(`../src/lib/${name.slice(2)}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  modules.set(name, exports);
  new Function("require", "exports", outputText)(load, exports);
  return exports;
}

const settings = load("./ttsSettings");
await settings.ensureTtsPrefsLoaded();

// 1) 旧版字段迁移成一份带稳定 id 的配置，并立即回写 v2
assert.equal(writes.length, 1, "迁移应回写一次 readerx.tts");
assert.equal(writes[0].key, "readerx.tts");
assert.equal(writes[0].value.version, 2);
assert.equal(writes[0].value.configs.length, 1);
const first = settings.ttsConfigs()[0];
assert.match(first.id, /^cfg-[a-z0-9]+-[a-z0-9]+$/, `配置 id 格式: ${first.id}`);
assert.equal(first.name, "tts.example.com", "旧地址的主机名作为默认配置名");
assert.equal(first.method, "POST");
assert.equal(first.url, stored.httpUrl);
assert.equal(first.body, stored.httpBody);
assert.equal(writes[0].value.activeConfigId, first.id);
assert.equal(settings.currentTtsConfigId(), first.id);

// 2) 改地址 / 改配置名 / 改 body 都保持同一配置 id 与同一缓存指纹
const fingerprint = load("./httpTts").httpCacheFingerprint();
assert.equal(fingerprint, `config:${first.id}`);
settings.renameTtsConfig(first.id, "新的名字");
settings.setHttpTtsUrl("https://other.example.net/say?t={$TEXT}");
settings.setHttpTtsBody("t={$TEXT}");
assert.equal(settings.currentTtsConfigId(), first.id, "改地址/名字不能换配置 id");
assert.equal(settings.ttsConfigs()[0].name, "新的名字");
assert.equal(settings.httpTtsUrl(), "https://other.example.net/say?t={$TEXT}");
assert.equal(load("./httpTts").httpCacheFingerprint(), fingerprint, "缓存指纹不能含地址/名称/body");

// 3) 声明 {$RATE} 时倍速必须并入指纹（同一配置、同一句、不同倍速音频不同）
settings.setHttpTtsUrl("https://other.example.net/say?t={$TEXT}&r={$RATE}");
const rated = load("./httpTts").httpCacheFingerprint();
assert.notEqual(rated, fingerprint);
assert.equal(rated, `config:${first.id}\u0000rate=1.5`);

// 4) 新增配置会选中它；删除后回到相邻配置；最后一份不允许删除
const second = settings.addTtsConfig();
assert.notEqual(second, first.id);
assert.equal(settings.ttsConfigs().length, 2);
assert.equal(settings.ttsActiveConfigId(), second);
assert.equal(settings.httpTtsUrl(), "", "新配置从空地址开始");
assert.equal(settings.removeTtsConfig(second), first.id);
assert.equal(settings.ttsConfigs().length, 1);
assert.equal(settings.ttsActiveConfigId(), first.id);
assert.equal(settings.removeTtsConfig(first.id), null, "至少保留一份配置");
assert.equal(settings.ttsConfigs().length, 1);
assert.equal(settings.currentTtsConfigId(), first.id);

console.log("TTS 多配置：v1 迁移、配置 id 稳定、缓存指纹与增删选择通过");
