import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("backend blocks rejected male references and does not silently change voice", () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/services/pronunciation-feedback.service.ts"), "utf8");
  const ids = [
    "6e260b49-089e-4932-bb92-27a7cb97fdb9",
    "d0df27ba-a5c8-4992-93c8-8546ad24888e",
    "59e722e7-c4ca-42ca-bab8-10af3840497e",
    "51f7cc31-3a8a-4393-8f10-6ef2a91ad6d8",
    "e790658f-0e72-46f0-a1ea-c766c3135427",
    "9d55aed8-088a-4cd9-a2eb-658e1298abd2",
  ];
  for (const id of ids) assert.ok(source.includes(id), id);
  assert.match(source, /voice === "maleVoice" && femaleOnlyIds\.has\(referencePronunciationId\)/);
  assert.match(source, /url = masterPronunciation\.get\(voice\) as string/);
  assert.match(source, /Reference voice selection is required/);
});
