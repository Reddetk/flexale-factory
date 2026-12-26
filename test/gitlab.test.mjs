import { test } from "node:test";
import assert from "node:assert/strict";
import {
  verifyGitlabToken,
  parseGitlabMrEvent,
  mrEventTransition,
  colleagueSlots,
  reviewPrompt,
} from "../src/gitlab.mjs";

const headers = {
  "x-gitlab-event": "Merge Request Hook",
  "x-gitlab-token": "secret",
};
const basePayload = (attrs, user = { username: "dev" }) => ({
  object_attributes: {
    iid: 7,
    title: "T-0230: smoke",
    description: "",
    source_branch: "feature/T-0230-smoke",
    target_branch: "main",
    url: "https://gitlab.example/mr/7",
    state: "opened",
    action: "open",
    ...attrs,
  },
  user,
});

test("gitlab token verification", () => {
  assert.equal(verifyGitlabToken("secret", "secret"), true);
  assert.equal(verifyGitlabToken("wrong", "secret"), false);
  assert.equal(verifyGitlabToken(undefined, "secret"), false);
  assert.equal(verifyGitlabToken(undefined, ""), true);
});

test("MR event parsed from branch/title; non-MR ignored", () => {
  const evt = parseGitlabMrEvent(headers, basePayload({}));
  assert.equal(evt.ticket, "T-0230");
  assert.equal(evt.action, "open");
  assert.equal(evt.mrIid, 7);
  assert.equal(parseGitlabMrEvent({ "x-gitlab-event": "Push Hook" }, basePayload({})), null);
  assert.equal(parseGitlabMrEvent(headers, { object_attributes: { title: "no ticket" } }), null);
});

test("MR workflow: open -> In Review; merge -> In QA; close -> In Dev", () => {
  assert.deepEqual(mrEventTransition(parseGitlabMrEvent(headers, basePayload({ action: "open" }))), {
    from: ["In Dev"],
    to: "In Review",
    event: "open",
  });
  assert.deepEqual(mrEventTransition(parseGitlabMrEvent(headers, basePayload({ action: "merge", state: "merged" }))), {
    from: ["In Dev", "In Review"],
    to: "In QA",
    event: "merge",
  });
  assert.deepEqual(mrEventTransition(parseGitlabMrEvent(headers, basePayload({ action: "close", state: "closed" }))), {
    from: ["In Review"],
    to: "In Dev",
    event: "close",
  });
  assert.equal(
    mrEventTransition(parseGitlabMrEvent(headers, basePayload({ action: "update", state: "opened" }))).event,
    "open",
  );
});

test("colleagues are same-position other slots; review prompt carries envelope", () => {
  const slots = [
    { id: "backend-dev-auth", position: "backend-dev" },
    { id: "backend-dev-ai", position: "backend-dev" },
    { id: "qa-manual-explorer-1", position: "qa" },
  ];
  const cols = colleagueSlots(slots, "backend-dev-auth");
  assert.deepEqual(cols.map((c) => c.id), ["backend-dev-ai"]);
  const p = reviewPrompt({ ticket: "T-0230", mrIid: 7, url: "u", sourceBranch: "b", targetBranch: "main" }, cols[0]);
  assert.match(p, /^FACTORY-REVIEW \{/);
  assert.match(p, /T-0230/);
});
