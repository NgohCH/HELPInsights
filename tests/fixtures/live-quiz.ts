import assert from "node:assert/strict";
import { definition as defaultDefinition, surveyFixture } from "./survey.ts";

export const twoQuestionGame = {
  ...defaultDefinition,
  title: "Synthetic two-question Game Show",
  pages: [
    {
      ...defaultDefinition.pages[0],
      questions: [
        ...defaultDefinition.pages[0].questions,
        {
          id: "venue",
          code: "workshop_venue",
          title: "Which room should the workshop use?",
          type: "single_choice",
          required: true,
          options: [
            { code: "useful", label: "Annex" },
            { code: "not_useful", label: "Main room" },
          ],
        },
      ],
    },
  ],
};

export async function liveQuizFixture(
  definition = defaultDefinition,
  defaultHeaders?: Record<string, string>,
) {
  const fixture = surveyFixture();
  const baseUrl = fixture.stack.baseUrl();
  const api = (
    path: string,
    method = "GET",
    body?: object,
    authorization?: string,
    headers?: Record<string, string>,
  ) =>
    fetch(baseUrl + "/api/v1" + path, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(authorization ? { Authorization: authorization } : {}),
        // Synchronous Docker assertions may outlast the server keep-alive window.
        Connection: "close",
        ...defaultHeaders,
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  const owner = "Bearer " + fixture.ownerToken;
  const outsider = "Bearer " + fixture.outsiderToken;
  const created = await api(
    "/surveys",
    "POST",
    {
      workspaceId: fixture.workspace,
      title: definition.title,
      privacyMode: "anonymous",
      retentionPolicyId: fixture.retentionPolicy,
    },
    owner,
  );
  assert.equal(created.status, 201);
  const { id } = await created.json();
  assert.equal(
    (
      await api("/surveys/" + id + "/draft", "PUT", definition, owner, {
        "If-Match": '"1"',
      })
    ).status,
    200,
  );
  const published = await api(
    "/surveys/" + id + "/publish",
    "POST",
    undefined,
    owner,
  );
  assert.equal(published.status, 201);
  const { id: quizVersionId, publicToken } = await published.json();
  return { ...fixture, api, owner, outsider, quizVersionId, publicToken };
}
