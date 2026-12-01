import { test } from "node:test";
import assert from "node:assert/strict";
import { t, I18N_KEYS } from "../src/lib/i18n.js";

test("t returns EN/EL, interpolates, and echoes unknown keys", () => {
  assert.equal(t("resolved", "en-US"), "Resolved");
  assert.equal(t("resolved", "el-GR"), "Επιλύθηκε");
  assert.equal(t("analyzing_with", "el", { label: "Qwen" }), "Ανάλυση με Qwen...");
  assert.equal(t("nope", "en"), "nope");
});

test("every key has both languages", () => {
  for (const k of I18N_KEYS) assert.notEqual(t(k, "en"), t(k, "el"), k);
});
