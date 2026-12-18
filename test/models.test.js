import test from "node:test";
import assert from "node:assert/strict";
import { lastMessageText, messageText, parseJsonObject } from "../src/models.js";

test("messageText joins string content and content parts", () => {
  assert.equal(messageText({ content: "plain" }), "plain");
  assert.equal(messageText({ content: [{ text: "a" }, { text: "b" }] }), "ab");
  assert.equal(messageText({ content: [{ type: "image" }] }), "");
  assert.equal(messageText(undefined), "");
});

test("lastMessageText returns the last non-empty message", () => {
  const messages = [
    { role: "system", content: "instructions" },
    { role: "user", content: "first" },
    { role: "assistant", content: "" },
    { role: "user", content: "second" }
  ];
  assert.equal(lastMessageText(messages), "second");
  assert.equal(lastMessageText([]), "");
});

test("parseJsonObject finds an object embedded in prose", () => {
  assert.deepEqual(parseJsonObject('brief follows: {"a": 1, "b": {"c": 2}} thanks'), { a: 1, b: { c: 2 } });
  assert.equal(parseJsonObject("no json here"), undefined);
  assert.equal(parseJsonObject("{not json}"), undefined);
  assert.equal(parseJsonObject(undefined), undefined);
});
