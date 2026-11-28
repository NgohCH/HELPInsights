import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { LiveSnapshot } from "../../apps/api/live-quiz-transport.ts";
import { observeLiveRoom } from "../fixtures/live-room-socket.ts";
import { pollDefinition } from "../fixtures/live-poll.ts";
import { liveQuizFixture } from "../fixtures/live-quiz.ts";
import { universityResearchAuthor } from "../fixtures/research-consent.ts";

const rules = [
  {
    questionCode: "workshop_rating",
    hint: "Think about the workshop goal.",
    explanation: "The example connects practice to the workshop goal.",
    correctOptionCode: "useful",
  },
  {
    questionCode: "workshop_venue",
    hint: "Compare the room to the activity.",
    explanation: "The activity requires space to practise.",
    correctOptionCode: "not_useful",
  },
];

async function setup() {
  const fixture = await liveQuizFixture(pollDefinition);
  const host = universityResearchAuthor(fixture);
  const api: typeof fixture.api = (
    path,
    method,
    body,
    authorization,
    headers,
  ) =>
    fixture.api(path, method, body, authorization, {
      Connection: "close",
      ...headers,
    });
  const create = (classroom?: object) =>
    api(
      "/live-sessions",
      "POST",
      {
        quizVersionId: fixture.quizVersionId,
        mode: "classroom_learning",
        ...(classroom && { classroom }),
      },
      undefined,
      host,
    );

  async function room(classroom?: object) {
    const response = await create(classroom);
    assert.equal(response.status, 201, "Classroom Learning lobby creation");
    const { id, pin } = await response.json();
    const endpoint = "/live-sessions/" + id;
    assert.equal(typeof pin, "string");
    async function join() {
      const admitted = await api("/live-sessions/join", "POST", { pin });
      assert.equal(admitted.status, 200);
      const { participantToken, snapshot } = await admitted.json();
      assert.equal(snapshot.mode, "classroom_learning");
      assert.equal(snapshot.id, id);
      return "Participant " + participantToken;
    }
    const command = (command: string, revision: number) =>
      api(
        endpoint + "/commands",
        "POST",
        { command, expectedRevision: String(revision) },
        undefined,
        host,
      );
    const answer = (
      guest: string,
      key: string,
      openedRevision: number,
      option: string,
      questionId = "rating",
    ) =>
      api(
        endpoint + "/answers",
        "POST",
        { questionId, answer: option, openedRevision },
        guest,
        { "Idempotency-Key": key },
      );
    async function snapshot(guest?: string) {
      const result = await api(
        endpoint,
        "GET",
        undefined,
        guest,
        guest ? undefined : host,
      );
      assert.equal(result.status, 200);
      const value = await result.json();
      for (const field of [
        "participants",
        "leaderboard",
        "turnout",
        "results",
        "classroom",
      ]) {
        assert.equal(Object.hasOwn(value, field), false, field);
      }
      assert.doesNotMatch(
        JSON.stringify(value),
        /correctOptionCode|participantToken/,
      );
      if (guest) assert.equal(Object.hasOwn(value, "quizVersionId"), false);
      return value;
    }

    return { id, join, command, answer, snapshot };
  }

  return { ...fixture, create, room };
}

test("Classroom Learning gates hints, explanations and each guest's score at the current durable revision", async () => {
  const { room, quizVersionId, sql } = await setup();
  const { id, join, command, answer, snapshot } = await room({
    privateScoring: true,
    questions: rules,
  });
  const [first, second] = await Promise.all([join(), join()]);
  assert.equal((await command("start", 1)).status, 200);
  assert.equal((await command("next_question", 2)).status, 200);
  const before = await snapshot(first);
  assert.equal(before.question.openedRevision, 3);
  assert.equal(before.question.closesAt, undefined);
  assert.equal(before.question.hint, undefined);
  assert.equal(before.question.explanation, undefined);
  assert.equal(before.yourScore, undefined);
  assert.equal((await command("reveal_explanation", 3)).status, 409);
  const hints = await Promise.all([
    command("show_hint", 3),
    command("show_hint", 3),
  ]);
  assert.deepEqual(hints.map(({ status }) => status).sort(), [200, 409]);
  const hinted = await snapshot(second);
  assert.equal(hinted.revision, 4);
  assert.equal(hinted.question.openedRevision, 3);
  assert.equal(hinted.question.hint, rules[0].hint);
  assert.equal(hinted.question.explanation, undefined);
  assert.equal(hinted.yourScore, undefined);

  const key = randomUUID();
  const [accepted, replay] = await Promise.all([
    answer(first, key, 3, "useful"),
    answer(first, key, 3, "useful"),
  ]);
  assert.equal(accepted.status, 200);
  assert.equal(replay.status, 200);
  const receipt = await accepted.json();
  assert.deepEqual(await replay.json(), receipt);
  assert.deepEqual(Object.keys(receipt).sort(), ["acceptedAt", "questionId"]);
  assert.equal((await answer(first, randomUUID(), 3, "useful")).status, 409);
  assert.equal(
    (await answer(second, randomUUID(), 3, "not_useful")).status,
    200,
  );
  const storedScores = () =>
    sql(`
      SELECT option_code, points, rule_version, question_revision
      FROM public.live_poll_votes WHERE session_id = '${id}'
      ORDER BY option_code
    `);
  const scoresBeforeReveal = storedScores();
  assert.equal(
    scoresBeforeReveal,
    "not_useful|0|classroom_accuracy_v1|3\nuseful|1|classroom_accuracy_v1|3",
  );
  assert.equal((await snapshot(first)).yourScore, undefined);
  assert.equal((await command("close_question", 4)).status, 200);
  const afterClose = await answer(first, key, 3, "useful");
  assert.equal(afterClose.status, 200);
  assert.deepEqual(await afterClose.json(), receipt);
  assert.equal(storedScores(), scoresBeforeReveal);
  assert.equal((await snapshot(first)).question.explanation, undefined);
  assert.equal((await snapshot(second)).yourScore, undefined);
  assert.equal((await command("show_hint", 5)).status, 409);
  assert.equal((await command("reveal_explanation", 5)).status, 200);

  const firstAfter = await snapshot(first);
  const secondAfter = await snapshot(second);
  assert.equal(firstAfter.question.explanation, rules[0].explanation);
  assert.equal(secondAfter.question.explanation, rules[0].explanation);
  assert.equal(firstAfter.yourScore, 1);
  assert.equal(secondAfter.yourScore, 0);
  assert.equal((await snapshot()).yourScore, undefined);
  assert.equal((await command("next_question", 6)).status, 200);
  const next = await snapshot(first);
  assert.equal(next.question.id, "venue");
  assert.equal(next.question.openedRevision, 7);
  assert.equal(next.question.hint, undefined);
  assert.equal(next.question.explanation, undefined);
  assert.equal(next.yourScore, undefined);
  assert.equal(next.hasVoted, false);
  assert.equal((await answer(first, randomUUID(), 3, "useful")).status, 409);
  assert.equal(
    sql(
      "SELECT count(*) FROM public.live_poll_votes WHERE session_id = '" +
        id +
        "'",
    ),
    "2",
  );
  assert.equal(
    sql(
      "SELECT count(*) FROM public.responses WHERE survey_version_id = '" +
        quizVersionId +
        "'",
    ),
    "0",
  );
});

test("Classroom Learning defaults to no score and atomically rejects bad publication rules", async () => {
  const { create, room, quizVersionId, sql } = await setup();
  for (const classroom of [
    { privateScoring: true, questions: [rules[0]] },
    {
      privateScoring: true,
      questions: [rules[0], { ...rules[1], correctOptionCode: "unknown" }],
    },
    { questions: [rules[0], { ...rules[1], questionCode: "not-in-version" }] },
    { questions: [rules[0], rules[0]] },
    { questions: [{ ...rules[0], hint: "h".repeat(501) }] },
  ]) {
    assert.equal((await create(classroom)).status, 400);
  }
  assert.equal(
    sql(
      "SELECT count(*) FROM public.live_sessions WHERE quiz_version_id = '" +
        quizVersionId +
        "'",
    ),
    "0",
  );

  const { id, join, command, answer, snapshot } = await room({
    questions: [
      {
        questionCode: "workshop_rating",
        explanation: "Discuss your reasoning.",
      },
    ],
  });
  const guest = await join();
  assert.equal((await command("start", 1)).status, 200);
  assert.equal((await command("next_question", 2)).status, 200);
  assert.equal((await answer(guest, randomUUID(), 3, "useful")).status, 200);
  assert.equal((await command("close_question", 3)).status, 200);
  assert.equal((await command("reveal_explanation", 4)).status, 200);
  const revealed = await snapshot(guest);
  assert.equal(revealed.question.explanation, "Discuss your reasoning.");
  assert.equal(Object.hasOwn(revealed, "yourScore"), false);
  assert.equal(
    sql(
      `SELECT points IS NULL, rule_version IS NULL FROM public.live_poll_votes WHERE session_id = '${id}'`,
    ),
    "t|t",
  );
});

test("an existing Classroom room keeps an expired survey out of disposal", async () => {
  const { api, owner, room, workspace, quizVersionId, sql } = await setup();
  const { id } = await room();
  const surveyId = sql(
    "SELECT survey_id FROM public.survey_versions WHERE id = '" +
      quizVersionId +
      "'",
  );
  const surveyPath = "/surveys/" + surveyId;
  const closed = await api(surveyPath + "/close", "POST", undefined, owner, {
    Connection: "close",
  });
  assert.equal(closed.status, 200);
  assert.equal((await closed.json()).status, "closed");
  sql(`
    UPDATE public.surveys SET expiry_at = now() - interval '1 day' WHERE id = '${surveyId}';
    INSERT INTO public.retention_hold_approvers (workspace_id, user_id)
    SELECT workspace_id, user_id FROM public.workspace_memberships
    WHERE workspace_id = '${workspace}' AND role = 'owner';
  `);
  const status = await api(surveyPath + "/retention", "GET", undefined, owner, {
    Connection: "close",
  });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).disposition, "eligible");
  const preview = await api(
    surveyPath + "/retention/disposal-preview",
    "GET",
    undefined,
    owner,
    { Connection: "close" },
  );
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).disposition, "live_session_present");
  assert.equal(
    sql("SELECT mode FROM public.live_sessions WHERE id = '" + id + "'"),
    "classroom_learning",
  );
});

test(
  "50 Classroom guests answer two questions and receive only their own durable scores",
  { timeout: 60_000 },
  async () => {
    const { room, stack, sql, quizVersionId } = await setup();
    const { id, join, answer, command } = await room({
      privateScoring: true,
      questions: rules,
    });
    // Place this synthetic cohort in its own normal rate-limit window.
    sql(
      "UPDATE public.live_join_budget SET started_at = now() - interval '1 minute'",
    );
    const credentials = await Promise.all(Array.from({ length: 50 }, join));
    assert.equal(new Set(credentials).size, 50);
    const baseUrl = stack.baseUrl();
    const frames: LiveSnapshot[][] = credentials.map(() => []);
    const sockets = credentials.map((credential, index) =>
      observeLiveRoom(baseUrl, id, credential, (snapshot) =>
        frames[index].push(snapshot),
      ),
    );
    try {
      await Promise.all(
        sockets.map((socket) => socket.until(({ state }) => state === "lobby")),
      );
      assert.equal((await command("start", 1)).status, 200);
      const stages = [
        {
          question: "rating",
          opening: 3,
          current: 4,
          command: 2,
          hint: true,
          correct: "useful",
        },
        {
          question: "venue",
          opening: 7,
          current: 7,
          command: 6,
          hint: false,
          correct: "not_useful",
        },
      ];
      for (const stage of stages) {
        assert.equal(
          (await command("next_question", stage.command)).status,
          200,
        );
        await Promise.all(
          sockets.map((socket) =>
            socket.until(
              ({ question }) =>
                question?.id === stage.question && question.open,
            ),
          ),
        );
        if (stage.hint)
          assert.equal((await command("show_hint", stage.opening)).status, 200);
        const keys = credentials.map(() => randomUUID());
        const selected = (index: number) =>
          index % 2 === 0
            ? stage.correct
            : stage.correct === "useful"
              ? "not_useful"
              : "useful";
        const started = performance.now();
        const receipts = await Promise.all(
          credentials.map(async (credential, index) => {
            const response = await answer(
              credential,
              keys[index],
              stage.opening,
              selected(index),
              stage.question,
            );
            assert.equal(
              response.status,
              200,
              stage.question + " guest " + index,
            );
            const receipt = await response.json();
            assert.equal(Object.hasOwn(receipt, "points"), false);
            assert.equal(Object.hasOwn(receipt, "yourScore"), false);
            return receipt;
          }),
        );
        const receiptMs = Math.round(performance.now() - started);
        const unrevealed = await Promise.all(
          sockets.map((socket) =>
            socket.until(
              ({ question, hasVoted }) =>
                question?.id === stage.question &&
                hasVoted === true &&
                (!stage.hint || question.hint === rules[0].hint),
            ),
          ),
        );
        for (const snapshot of unrevealed) {
          assert.equal(snapshot.question?.openedRevision, stage.opening);
          assert.equal(snapshot.yourScore, undefined);
          assert.equal(snapshot.question?.explanation, undefined);
          assert.equal(snapshot.results, undefined);
          assert.doesNotMatch(
            JSON.stringify(snapshot),
            /correctOptionCode|participantToken|leaderboard/,
          );
        }
        const idempotent = await answer(
          credentials[0],
          keys[0],
          stage.opening,
          selected(0),
          stage.question,
        );
        assert.equal(idempotent.status, 200);
        assert.deepEqual(await idempotent.json(), receipts[0]);
        assert.equal(
          (await command("close_question", stage.current)).status,
          200,
        );
        assert.equal(
          (await command("reveal_explanation", stage.current + 1)).status,
          200,
        );
        const revealed = await Promise.all(
          sockets.map((socket) =>
            socket.until(
              ({ question, yourScore }) =>
                question?.id === stage.question && yourScore !== undefined,
            ),
          ),
        );
        for (const [index, snapshot] of revealed.entries()) {
          assert.equal(snapshot.yourScore, index % 2 === 0 ? 1 : 0);
          assert.equal(snapshot.results, undefined);
          assert.doesNotMatch(
            JSON.stringify(snapshot),
            /correctOptionCode|participantToken|leaderboard/,
          );
        }
        console.log(
          "Classroom " +
            stage.question +
            " 50 HTTP receipts " +
            receiptMs +
            " ms, through WebSocket reveal " +
            Math.round(performance.now() - started) +
            " ms",
        );
      }

      assert.equal((await command("end", 9)).status, 200);
      await Promise.all(
        sockets.map((socket) => socket.until(({ state }) => state === "ended")),
      );
      for (const [index, snapshots] of frames.entries()) {
        for (const snapshot of snapshots) {
          assert.deepEqual(
            Object.keys(snapshot).filter(
              (key) =>
                ![
                  "id",
                  "mode",
                  "state",
                  "revision",
                  "question",
                  "hasVoted",
                  "yourScore",
                ].includes(key),
            ),
            [],
            "Classroom guest snapshot has an unexpected field",
          );
          const question = snapshot.question;
          if (!question) {
            assert.equal(snapshot.yourScore, undefined);
            continue;
          }
          assert.deepEqual(
            Object.keys(question).filter(
              (key) =>
                ![
                  "id",
                  "title",
                  "options",
                  "openedRevision",
                  "open",
                  "hint",
                  "explanation",
                ].includes(key),
            ),
            [],
            "Classroom guest question has an unexpected field",
          );
          for (const option of question.options) {
            assert.deepEqual(Object.keys(option).sort(), ["code", "label"]);
          }
          const stage = stages.find((stage) => stage.question === question.id);
          assert.ok(
            stage,
            "Guest frame belongs to the active Classroom publication",
          );
          if (snapshot.revision < stage.current + 2) {
            assert.equal(
              snapshot.yourScore,
              undefined,
              "Score preceded reveal",
            );
            assert.equal(
              question.explanation,
              undefined,
              "Explanation preceded reveal",
            );
          } else if (snapshot.yourScore !== undefined) {
            assert.equal(
              snapshot.yourScore,
              index % 2 === 0 ? 1 : 0,
              "Guest received another guest's score",
            );
          }
        }
      }

      const stored = sql(`
        SELECT question_id, points, rule_version, count(*), count(DISTINCT participant_id)
        FROM public.live_poll_votes WHERE session_id = '${id}'
        GROUP BY 1, 2, 3 ORDER BY 1, 2
      `);
      assert.equal(
        stored,
        [
          "rating|0|classroom_accuracy_v1|25|25",
          "rating|1|classroom_accuracy_v1|25|25",
          "venue|0|classroom_accuracy_v1|25|25",
          "venue|1|classroom_accuracy_v1|25|25",
        ].join("\n"),
      );
      assert.equal(
        sql(
          `SELECT count(*) FROM public.responses WHERE survey_version_id = '${quizVersionId}'`,
        ),
        "0",
      );
    } finally {
      for (const socket of sockets) socket.close();
    }
  },
);
