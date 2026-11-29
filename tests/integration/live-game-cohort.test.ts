import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { LiveSnapshot } from "../../apps/api/live-quiz-transport.ts";
import { liveQuizFixture, twoQuestionGame } from "../fixtures/live-quiz.ts";
import { observeLiveRoom } from "../fixtures/live-room-socket.ts";

test(
  "50 Game Show players answer two timed questions and read their own released total",
  { timeout: 180_000 },
  async (context) => {
    const { api, owner, quizVersionId, stack, sql } =
      await liveQuizFixture(twoQuestionGame);
    // The ordinary admission window is shared by every room in this isolated stack.
    // Keep both this cohort and the next independent workflow in their own window.
    async function waitForAdmissionWindow() {
      const remaining = Number(
        sql(`SELECT coalesce(max(ceil(extract(epoch FROM
        started_at + interval '1 minute' - clock_timestamp()) * 1000)), 0)
        FROM public.live_join_budget WHERE singleton`),
      );
      assert.ok(Number.isFinite(remaining));
      if (remaining > 0) await wait(remaining + 1);
    }
    await waitForAdmissionWindow();
    context.after(waitForAdmissionWindow);
    const rules = [
      {
        questionCode: "workshop_rating",
        correctOptionCode: "useful",
        durationSeconds: 90,
      },
      {
        questionCode: "workshop_venue",
        correctOptionCode: "not_useful",
        durationSeconds: 120,
      },
    ];
    const created = await api(
      "/live-sessions",
      "POST",
      { quizVersionId, mode: "game_show", scoring: { questions: rules } },
      owner,
    );
    assert.equal(created.status, 201);
    const { id, pin } = await created.json();
    assert.match(id, /^[a-f0-9-]{36}$/);
    const path = "/live-sessions/" + id;
    let revision = 1;
    async function command(command: string): Promise<LiveSnapshot> {
      const response = await api(
        path + "/commands",
        "POST",
        { command, expectedRevision: String(revision) },
        owner,
      );
      assert.equal(response.status, 200, command);
      const next = await response.json();
      assert.equal(next.id, id);
      assert.equal(next.revision, revision + 1);
      revision = next.revision;
      return next;
    }
    const players = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const admitted = await api("/live-sessions/join", "POST", { pin });
        assert.equal(admitted.status, 200);
        return "Participant " + (await admitted.json()).participantToken;
      }),
    );
    assert.equal(new Set(players).size, 50);
    const base = stack.baseUrl();
    const frames: LiveSnapshot[][] = players.map(() => []);
    const sockets = players.map((player, index) =>
      observeLiveRoom(base, id, player, (s) => frames[index].push(s)),
    );
    try {
      await Promise.all(
        sockets.map((s) =>
          s.until((frame) => frame.id === id && frame.state === "lobby"),
        ),
      );
      await command("start");
      for (const stage of [
        {
          question: "rating",
          correct: "useful",
          other: "not_useful",
          numberCorrect: 33,
        },
        {
          question: "venue",
          correct: "not_useful",
          other: "useful",
          numberCorrect: 16,
        },
      ]) {
        const opened = await command("next_question");
        const question = opened.question;
        assert.ok(question?.open);
        assert.equal(question.id, stage.question);
        assert.ok(question.closesAt);
        const openedRevision = opened.revision;
        await Promise.all(
          sockets.map((socket) =>
            socket.until(
              (snapshot) =>
                snapshot.question?.id === stage.question &&
                snapshot.question.open &&
                snapshot.question.closesAt === question.closesAt,
            ),
          ),
        );
        const start = performance.now();
        await Promise.all(
          players.map(async (player, index) => {
            const response = await api(
              path + "/answers",
              "POST",
              {
                questionId: stage.question,
                openedRevision,
                answer:
                  index < stage.numberCorrect ? stage.correct : stage.other,
              },
              player,
              { "Idempotency-Key": randomUUID() },
            );
            assert.equal(
              response.status,
              200,
              stage.question + " player " + index,
            );
            const receipt = await response.json();
            assert.deepEqual(Object.keys(receipt).sort(), [
              "acceptedAt",
              "questionId",
            ]);
            assert.equal(receipt.questionId, stage.question);
            assert.ok(
              Date.parse(receipt.acceptedAt) <= Date.parse(question.closesAt!),
            );
          }),
        );
        await Promise.all(
          sockets.map((socket) =>
            socket.until(
              (snapshot) =>
                snapshot.question?.id === stage.question &&
                snapshot.hasVoted === true,
            ),
          ),
        );
        console.log(
          stage.question,
          "50 receipts and socket acknowledgements in",
          Math.round(performance.now() - start),
          "ms",
        );
        await command("close_question");
      }
      await command("end");
      await Promise.all(
        sockets.map((socket) =>
          socket.until((snapshot) => snapshot.state === "ended"),
        ),
      );
      await Promise.all(
        players.map(async (player) => {
          const result = await api(path + "/results", "GET", undefined, player);
          assert.equal(result.status, 409);
          assert.equal(
            (await result.json()).message,
            "Scores have not been released",
          );
        }),
      );
      assert.equal(
        sql(`SELECT question_id,count(*),count(DISTINCT participant_id),sum(points)
      FROM public.live_game_attempts WHERE session_id='${id}' GROUP BY question_id ORDER BY question_id`),
        "rating|50|50|33000\nvenue|50|50|16000",
      );
      const released = await command("release_scores");
      assert.equal(released.scoresReleased, true);
      await Promise.all(
        sockets.map((socket) =>
          socket.until((snapshot) => snapshot.revision === released.revision),
        ),
      );
      await Promise.all(
        players.map(async (player, index) => {
          const result = await api(path + "/results", "GET", undefined, player);
          assert.equal(result.status, 200);
          assert.equal(result.headers.get("cache-control"), "no-store");
          const expected = index < 16 ? 2000 : index < 33 ? 1000 : 0;
          assert.deepEqual(await result.json(), { points: expected });
        }),
      );
      for (const history of frames) {
        assert.doesNotMatch(
          JSON.stringify(history),
          /"(?:points|yourScore|score|scoresReleased|leaderboard|results|correctOptionCode|participantToken|participants)":/,
        );
      }
    } finally {
      for (const socket of sockets) socket.close();
    }
  },
);
