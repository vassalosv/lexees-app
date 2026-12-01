import { test } from "node:test";
import assert from "node:assert/strict";
import { isUncPath, validateSettingsPatch } from "../settings.js";

test("isUncPath (win32): only drive-absolute paths are local", () => {
  for (const p of ["C:\\models\\a.gguf", "d:/data", "  C:\\x  "]) assert.equal(isUncPath(p, "win32"), false, p);
  for (const p of [
    "\\\\server\\share\\a.gguf",
    "//server/share",
    "\\/host/share",
    "/\\host\\share",
    "\\\\?\\UNC\\host\\share\\a.gguf",
    "\\??\\UNC\\host\\share\\a.gguf",
    "\\\\?\\C:\\a.gguf",
    "\\\\.\\pipe\\x",
    "\\host\\share",
    "C:relative",
    "relative\\dir",
    "",
    "C:\\a\0b",
    null,
  ]) assert.equal(isUncPath(p, "win32"), true, String(p));
});

test("isUncPath (posix): absolute, not //", () => {
  assert.equal(isUncPath("/home/u/.lexees", "linux"), false);
  assert.equal(isUncPath("//host/share", "linux"), true);
  assert.equal(isUncPath("rel/dir", "linux"), true);
});

test("validateSettingsPatch rejects network / relative data_dir and model path", () => {
  assert.match(validateSettingsPatch({ data_dir: "\\??\\UNC\\h\\s" }).error, /local absolute/);
  assert.match(validateSettingsPatch({ data_dir: "relative" }).error, /local absolute/);
  assert.match(validateSettingsPatch({ llm_model_path: "\\/host/share/m.gguf" }).error, /local absolute/);
  assert.equal(validateSettingsPatch({ data_dir: "" }).error, null);
  assert.equal(validateSettingsPatch({ llm_model_path: "" }).error, null);
});
