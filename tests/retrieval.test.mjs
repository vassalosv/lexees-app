import { test } from "node:test";
import assert from "node:assert/strict";
import { fold, tokenize, rankChunks, buildChatContext } from "../src/lib/retrieval.js";
import { estimateTokens } from "../src/lib/chunking.js";

test("fold strips Greek accents and normalises final sigma", () => {
  assert.equal(fold("Προϋπολογισμός"), "προυπολογισμοσ");
  assert.equal(fold("ΈΓΚΡΙΣΗ"), "εγκριση");
  assert.equal(fold("ς"), "σ");
});

test("tokenize drops stopwords", () => {
  assert.deepEqual(tokenize("the και budget"), ["budget"]);
});

test("rankChunks finds the accent-insensitive Greek match", () => {
  const chunks = ["Μιλήσαμε για τον καιρό και το φαγητό.", "Η έγκριση του προϋπολογισμού αναβλήθηκε.", "Άλλο θέμα εντελώς."];
  const r = rankChunks("Τι έγινε με τον προυπολογισμο;", chunks, 2);
  assert.equal(r[0].index, 1);
  assert.ok(r.every((x) => x.score > 0));
});

test("rankChunks returns [] with no keyword hit", () => {
  assert.deepEqual(rankChunks("zzzz", ["alpha beta", "gamma"], 3), []);
});

test("buildChatContext returns the whole transcript when it fits", () => {
  assert.equal(buildChatContext("Short meeting about budget.", null, "budget?", 1000), "Short meeting about budget.");
});

test("buildChatContext selects relevant chunks within budget", () => {
  const filler = Array.from({ length: 200 }, (_, i) => `Filler sentence ${i} about nothing in particular.`);
  filler[150] = "The launch date for Zeppelin was moved to September.";
  const ctx = buildChatContext(filler.join(" "), null, "When is the Zeppelin launch?", 400);
  assert.ok(ctx.includes("Zeppelin"));
  assert.ok(estimateTokens(ctx) <= 450);
});
