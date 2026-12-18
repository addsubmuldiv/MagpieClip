import test from "node:test";
import assert from "node:assert/strict";
import { PRESET_PROVIDERS, presetConfig, presetByBaseUrl, formEntryOf } from "../src/shared/providerPresets.ts";

test("each service has a ready-to-use model and a distinct HTTPS destination", () => {
  const ids = new Set();
  for (const preset of PRESET_PROVIDERS) {
    assert.ok(!ids.has(preset.id));
    ids.add(preset.id);
    const config = presetConfig(preset);
    assert.equal(config.apiKey, "");
    assert.ok(config.model.trim());
    assert.equal(config.model, preset.models[0]);
    for (const entry of preset.forms) {
      assert.equal(new URL(entry.baseUrl).protocol, "https:");
      assert.equal(presetByBaseUrl(entry.baseUrl + "/").preset.id, preset.id);
      assert.equal(formEntryOf(preset,entry.form), entry);
    }
  }
  assert.equal(presetByBaseUrl("https://api.openai.com.example.com/v1"), undefined);
});

test("default chat and Responses routes match the Rust transport", () => {
  for (const [id, url] of Object.entries({
    openai:"https://api.openai.com/v1/responses",
    claude:"https://api.anthropic.com/v1/chat/completions",
    gemini:"https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    deepseek:"https://api.deepseek.com/chat/completions",
    qwen:"https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  })) {
    const config = presetConfig(PRESET_PROVIDERS.find(p => p.id === id));
    assert.equal(config.baseUrl + (config.form === "responses" ? "/responses" : "/chat/completions"), url);
  }
});
