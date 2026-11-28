import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { formalFixture } from "../fixtures/live-formal-assessment.ts";
import { pollDefinition } from "../fixtures/live-poll.ts";

type Identity = { cookie: string };
type Question = {
  id: string;
  title: string;
  options: { code: string; label: string }[];
  openedRevision: number;
  open: boolean;
};
type Snapshot = {
  id: string;
  mode: "formal_assessment";
  state: "lobby" | "running" | "ended";
  revision: number;
  resultsReleased: boolean;
  quizVersionId?: string;
  question?: Question;
  hasVoted?: boolean;
  yourScore?: { points: number; maximum: number };
};

function keys(value: object, allowed: readonly string[]) {
  for (const key of Object.keys(value)) {
    assert.ok(allowed.includes(key), "Unexpected assessment field: " + key);
  }
}

function watch(
  url: URL,
  identity: Identity,
  audience: "host" | "learner",
  inspect: (snapshot: Snapshot) => void,
) {
  const socket = new WebSocket(url, {
    origin: url.origin.replace(/^ws/, "http"),
    headers: { Cookie: identity.cookie },
    handshakeTimeout: 5_000,
  });
  const frames: Snapshot[] = [];
  let failure: unknown;
  let disconnectExpected = false;
  socket.on("error", (error) => {
    if (!disconnectExpected) failure ??= error;
  });
  socket.once("open", () => socket.send(JSON.stringify({ audience })));
  socket.on("message", (frame, binary) => {
    try {
      assert.equal(binary, false);
      const message = JSON.parse(frame.toString());
      assert.deepEqual(Object.keys(message).sort(), ["snapshot", "type"]);
      assert.equal(message.type, "snapshot");
      inspect(message.snapshot);
      frames.push(message.snapshot);
    } catch (error) {
      failure ??= error;
    }
  });
  return {
    frames,
    close: () => socket.terminate(),
    expectDisconnect() {
      disconnectExpected = true;
    },
    get closed() {
      return socket.readyState === WebSocket.CLOSED;
    },
    check() {
      if (failure !== undefined) throw failure;
    },
    async until(label: string, matches: (snapshot: Snapshot) => boolean) {
      const deadline = performance.now() + 15_000;
      while (performance.now() < deadline) {
        if (failure !== undefined) throw failure;
        const frame = frames.find(matches);
        if (frame) return frame;
        assert.ok(
          socket.readyState < WebSocket.CLOSING,
          "Socket closed before " + label,
        );
        await delay(20);
      }
      assert.fail("No assessment frame for " + label);
    },
  };
}

test(
  "50 signed learners converge on two durable Formal questions and recover their private scores",
  { timeout: 120_000 },
  async () => {
    const fixture = await formalFixture("Synthetic Formal concurrency");
    const {
      api,
      host,
      learnerFirst,
      learnerSecond,
      secondLearner,
      policy,
      surveyId,
      version,
      sql,
      stack,
    } = fixture;
    const additional = Array.from({ length: 48 }, () => {
      const account = randomUUID();
      const subject = randomUUID();
      const proof = randomBytes(32).toString("base64url");
      return {
        account,
        subject,
        cookie: "__Host-helpinsights-session=" + proof,
        hash: createHash("sha256").update(proof).digest("hex"),
      };
    });
    const issuer = "http://oidc-simulator:3002";
    const values = <T>(projection: (item: (typeof additional)[number]) => T) =>
      additional.map(projection).join(",\n");
    const issued = sql(`
    INSERT INTO public.users (id, display_name) VALUES
    ${values(({ account }) => "('" + account + "', 'Synthetic concurrency learner')")};
    INSERT INTO public.institutional_principal_bindings (issuer, subject, user_id) VALUES
    ${values(({ account, subject }) => "('" + issuer + "', '" + subject + "', '" + account + "')")};
    INSERT INTO public.university_eligibility_grants (policy_id, user_id, expires_at) VALUES
    ${values(({ account }) => "('" + policy + "', '" + account + "', now() + interval '1 hour')")};
    SET ROLE helpinsights_identity;
    ${additional
      .map(
        ({ subject, hash }) =>
          "SELECT public.issue_university_session('" +
          issuer +
          "', '" +
          subject +
          "', decode('" +
          hash +
          "', 'hex'));",
      )
      .join("\n")}
  `);
    assert.deepEqual(issued.split(/\r?\n/), Array(48).fill("t"));
    const learners = [learnerFirst, secondLearner, ...additional];
    assert.equal(new Set(learners.map(({ cookie }) => cookie)).size, 50);

    const questions = [
      {
        id: "rating",
        code: "workshop_rating",
        correct: "useful",
        wrong: "not_useful",
      },
      {
        id: "venue",
        code: "workshop_venue",
        correct: "not_useful",
        wrong: "useful",
      },
    ];
    const correct = (question: number, learner: number) =>
      question === 0
        ? learner < 25
        : learner < 10 || (learner >= 25 && learner < 40);
    const scores = learners.map((_, index) => ({
      points: Number(correct(0, index)) + Number(correct(1, index)),
      maximum: 2,
    }));
    const created = await api(
      "/live-sessions",
      "POST",
      {
        mode: "formal_assessment",
        quizVersionId: version.id,
        surveyId,
        assessment: {
          questions: questions.map(({ code, correct }) => ({
            questionCode: code,
            correctOptionCode: correct,
          })),
        },
      },
      host,
    );
    assert.equal(created.status, 201);
    const lobby = await created.json();
    keys(lobby, [
      "id",
      "mode",
      "state",
      "revision",
      "quizVersionId",
      "pinExpiresAt",
      "pin",
    ]);
    const { id, pin } = lobby;
    assert.match(id, /^[a-f0-9-]{36}$/);
    assert.match(pin, /^[0-9]{8}$/);
    assert.equal(lobby.quizVersionId, version.id);
    assert.equal(lobby.mode, "formal_assessment");
    assert.equal(lobby.revision, 1);
    const endpoint = "/live-assessments/" + id;
    let releasedRevision = Infinity;
    const frozen = pollDefinition.pages.flatMap((page) => page.questions);

    function inspect(snapshot: Snapshot, learner?: number) {
      keys(snapshot, [
        "id",
        "mode",
        "state",
        "revision",
        "resultsReleased",
        "question",
        ...(learner === undefined
          ? ["quizVersionId", "hasNextQuestion"]
          : ["hasVoted", "yourScore"]),
      ]);
      assert.equal(snapshot.id, id);
      assert.equal(snapshot.mode, "formal_assessment");
      assert.ok(["lobby", "running", "ended"].includes(snapshot.state));
      assert.ok(Number.isSafeInteger(snapshot.revision));
      assert.equal(
        snapshot.resultsReleased,
        snapshot.revision >= releasedRevision,
      );
      if (learner === undefined)
        assert.equal(snapshot.quizVersionId, version.id);
      if (snapshot.question) {
        keys(snapshot.question, [
          "id",
          "title",
          "options",
          "openedRevision",
          "open",
        ]);
        const expected = frozen.find(({ id }) => id === snapshot.question?.id);
        assert.ok(expected, "Expected a question from the frozen publication");
        assert.equal(snapshot.question.title, expected.title);
        assert.deepEqual(snapshot.question.options, expected.options);
      }
      if (snapshot.hasVoted !== undefined)
        assert.equal(typeof snapshot.hasVoted, "boolean");
      if (snapshot.resultsReleased && learner !== undefined) {
        assert.equal(snapshot.state, "ended");
        assert.deepEqual(snapshot.yourScore, scores[learner]);
      } else {
        assert.equal(Object.hasOwn(snapshot, "yourScore"), false);
      }
    }

    function socketUrl(origin: string) {
      const url = new URL("/api/v1" + endpoint + "/socket", origin);
      url.protocol = "ws:";
      return url;
    }
    async function transition(
      command: string,
      revision: number,
    ): Promise<Snapshot> {
      const result = await api(
        endpoint + "/commands",
        "POST",
        { command, expectedRevision: String(revision) },
        host,
      );
      assert.equal(result.status, 200, command);
      const snapshot: Snapshot = await result.json();
      assert.equal(snapshot.revision, revision + 1);
      inspect(snapshot);
      return snapshot;
    }

    const previousWindow = sql(
      "SELECT to_jsonb(b)::text FROM public.live_join_budget b WHERE singleton",
    );
    sql("DELETE FROM public.live_join_budget WHERE singleton");
    const sockets: ReturnType<typeof watch>[] = [];
    try {
      const joinStarted = performance.now();
      const attempts = await Promise.all(
        learners.map(async (learner) => {
          const response = await api(
            "/live-assessments/join",
            "POST",
            { pin },
            learner,
          );
          assert.equal(response.status, 200);
          const attempt = await response.json();
          assert.deepEqual(Object.keys(attempt).sort(), [
            "attemptId",
            "roomId",
          ]);
          assert.equal(attempt.roomId, id);
          assert.match(attempt.attemptId, /^[a-f0-9-]{36}$/);
          return attempt.attemptId as string;
        }),
      );
      assert.equal(new Set(attempts).size, 50);
      const joinMs = Math.round(performance.now() - joinStarted);
      const budgetAfterJoin = sql(
        "SELECT attempts FROM public.live_join_budget WHERE singleton",
      );
      assert.equal(budgetAfterJoin, "50");
      const resume = async (identity: Identity, learner: number) => {
        const origin = stack.baseUrl();
        const response = await fetch(
          origin + "/api/v1" + endpoint + "/attempt",
          {
            headers: { Origin: origin, Cookie: identity.cookie },
            signal: AbortSignal.timeout(5_000),
          },
        );
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          roomId: id,
          attemptId: attempts[learner],
        });
      };
      await resume(learnerSecond, 0);

      const initialSocket = socketUrl(stack.baseUrl());
      const connectStarted = performance.now();
      const hostWire = watch(initialSocket, host, "host", inspect);
      const learnerWires = learners.map((identity, index) =>
        watch(initialSocket, identity, "learner", (frame) =>
          inspect(frame, index),
        ),
      );
      sockets.push(hostWire, ...learnerWires);
      const all = (label: string, predicate: (snapshot: Snapshot) => boolean) =>
        Promise.all(
          [hostWire, ...learnerWires].map((wire) =>
            wire.until(label, predicate),
          ),
        );
      await all("lobby", (snapshot) => snapshot.state === "lobby");
      const connectMs = Math.round(performance.now() - connectStarted);

      let current = await transition("start", 1);
      await all("start", (snapshot) => snapshot.revision === current.revision);
      const timings: { httpMs: number; convergeMs: number }[] = [];
      const expectedReceipts: Record<string, Record<string, string>> = {};
      const openings: number[] = [];
      for (const [index, question] of questions.entries()) {
        current = await transition("next_question", current.revision);
        assert.equal(current.question?.id, question.id);
        assert.equal(current.question.openedRevision, current.revision);
        const opening = current.revision;
        openings.push(opening);
        await all(
          question.id + " open",
          (snapshot) =>
            snapshot.question?.id === question.id &&
            snapshot.question.openedRevision === opening &&
            snapshot.question.open,
        );
        const started = performance.now();
        const receipts = await Promise.all(
          learners.map(async (identity, learner) => {
            const response = await api(
              endpoint + "/answers",
              "POST",
              {
                questionId: question.id,
                openedRevision: opening,
                answer: correct(index, learner)
                  ? question.correct
                  : question.wrong,
              },
              identity,
              { "Idempotency-Key": randomUUID() },
            );
            assert.equal(
              response.status,
              200,
              question.id + " learner " + learner,
            );
            const receipt = await response.json();
            assert.deepEqual(Object.keys(receipt).sort(), [
              "acceptedAt",
              "questionId",
              "receiptId",
            ]);
            assert.equal(receipt.questionId, question.id);
            assert.match(receipt.receiptId, /^[a-f0-9-]{36}$/);
            assert.match(receipt.acceptedAt, /^\d{4}-\d\d-\d\dT/);
            return receipt.receiptId as string;
          }),
        );
        const httpMs = Math.round(performance.now() - started);
        assert.equal(new Set(receipts).size, 50);
        expectedReceipts[question.id] = Object.fromEntries(
          attempts.map((attempt, learner) => [attempt, receipts[learner]]),
        );
        await Promise.all(
          learnerWires.map((wire) =>
            wire.until(
              question.id + " vote",
              (snapshot) =>
                snapshot.question?.id === question.id &&
                snapshot.question.openedRevision === opening &&
                snapshot.hasVoted === true,
            ),
          ),
        );
        timings.push({
          httpMs,
          convergeMs: Math.round(performance.now() - started),
        });
        current = await transition("close_question", current.revision);
        const closedRevision = current.revision;
        await all(
          question.id + " closed",
          (snapshot) =>
            snapshot.revision === closedRevision &&
            snapshot.question?.id === question.id &&
            !snapshot.question.open,
        );
      }
      assert.deepEqual(openings, [3, 5]);
      assert.deepEqual(
        hostWire.frames
          .filter((snapshot) => snapshot.question?.open)
          .map((snapshot) => snapshot.question?.id),
        ["rating", "venue"],
      );
      current = await transition("end", current.revision);
      await all(
        "end",
        (snapshot) => snapshot.state === "ended" && !snapshot.resultsReleased,
      );
      releasedRevision = current.revision + 1;
      current = await transition("release_results", current.revision);
      assert.equal(current.resultsReleased, true);
      await all("release", (snapshot) => snapshot.resultsReleased);

      function verifyDurability() {
        assert.equal(
          sql(`
        SELECT question_id, opened_revision, count(*), count(DISTINCT attempt_id), sum(points),
          count(*) FILTER (WHERE points = 0), count(DISTINCT rule_version), min(rule_version)
        FROM public.live_assessment_answers WHERE session_id = '${id}'
        GROUP BY question_id, opened_revision ORDER BY opened_revision
      `),
          "rating|3|50|50|25|25|1|formal_accuracy_v1\nvenue|5|50|50|25|25|1|formal_accuracy_v1",
        );
        assert.equal(
          sql(
            "SELECT count(*) FROM public.live_assessment_attempts WHERE session_id = '" +
              id +
              "'",
          ),
          "50",
        );
        const receiptLedger = sql(`
        SELECT jsonb_object_agg(question_id, receipts) FROM (
          SELECT question_id, jsonb_object_agg(attempt_id, receipt_id) AS receipts
          FROM public.live_assessment_answers WHERE session_id = '${id}' GROUP BY question_id
        ) q
      `);
        assert.deepEqual(JSON.parse(receiptLedger), expectedReceipts);
      }
      verifyDurability();

      // Restart the only app process after release, then recover a small set of sockets.
      sockets.forEach((wire) => wire.expectDisconnect());
      stack.compose("restart", "app");
      const origin = stack.baseUrl();
      const readyBy = performance.now() + 20_000;
      for (;;) {
        const response = await fetch(origin + "/api/v1/health/ready", {
          signal: AbortSignal.timeout(2_000),
        }).catch(() => null);
        if (response?.ok) break;
        assert.ok(
          performance.now() < readyBy,
          "App did not become ready after restart",
        );
        await delay(150);
      }
      const closedBy = performance.now() + 5_000;
      while (sockets.some((wire) => !wire.closed)) {
        assert.ok(
          performance.now() < closedBy,
          "Old sockets did not disconnect",
        );
        await delay(20);
      }
      const recoveredSocket = socketUrl(origin);
      const recoveredHost = watch(recoveredSocket, host, "host", inspect);
      sockets.push(recoveredHost);
      const recovering = [0, 49];
      const recoveredLearners = recovering.map((index) =>
        watch(
          recoveredSocket,
          index === 0 ? learnerSecond : learners[index],
          "learner",
          (frame) => inspect(frame, index),
        ),
      );
      sockets.push(...recoveredLearners);
      await Promise.all(
        [recoveredHost, ...recoveredLearners].map((wire) =>
          wire.until(
            "restart recovery",
            (snapshot) =>
              snapshot.revision === releasedRevision &&
              snapshot.resultsReleased,
          ),
        ),
      );
      await resume(learnerSecond, 0);
      verifyDurability();
      sockets.forEach((wire) => wire.check());
      console.log(
        "Formal concurrency single-process local timings (ms)",
        JSON.stringify({ joinMs, connectMs, answerWaves: timings }),
      );
    } finally {
      sockets.forEach((wire) => wire.close());
      sql("DELETE FROM public.live_join_budget WHERE singleton");
      if (previousWindow) {
        sql(
          "INSERT INTO public.live_join_budget SELECT * FROM jsonb_populate_record(NULL::public.live_join_budget, $window$" +
            previousWindow +
            "$window$::jsonb)",
        );
      }
    }
  },
);
