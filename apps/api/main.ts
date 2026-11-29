import { readFile } from "node:fs/promises";
import pg from "pg";
import { createApplication } from "./application.ts";
import { createLiveQuiz } from "./live-quiz.ts";
import { sessionRoutes } from "./sessions.ts";
import { entraProvider } from "./entra-provider.ts";
import { browserSignInRoutes, entraSignInRoutes } from "./entra-sign-in.ts";
import { publicCreatorProvider } from "./public-creator-provider.ts";
import { withTransaction } from "../../packages/database/transaction.ts";
import { institutionalOAuth } from "./institutional-oauth.ts";
import { surveyRoutes } from "./surveys.ts";
import { respondentRoutes } from "./respond.ts";
import {
  surveyInvitationRoutes,
  syntheticInvitationLinksEnabled,
} from "./survey-invitations.ts";
import { featureRoutes } from "./features.ts";
import { reportRoutes } from "./reports.ts";
import { templateRoutes } from "./templates.ts";
import { operationsRoutes } from "./operations.ts";
import { recoveryNoticeRoutes } from "./recovery-notices.ts";
import { toolSettingsRoutes } from "./tool-settings.ts";
import { publicCreatorApprovalRoutes } from "./public-creator-approvals.ts";
import { integrationSettingsRoutes } from "./integration-settings.ts";
import { retentionRoutes } from "./retention.ts";
import { syntheticRegistry } from "./registry.ts";
import { syntheticConsentEnabled } from "./research-consent.ts";
import {
  researchStudyRoutes,
  syntheticStudiesEnabled,
} from "./research-studies.ts";
import {
  caseHandoffRoutes,
  syntheticCaseHandoffEnabled,
} from "./case-handoff.ts";
import {
  hasCurrentSchema,
  loadMigrations,
} from "../../packages/database/migrate.ts";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const migrations = await loadMigrations();
const pool = new pg.Pool({
  connectionString,
  connectionTimeoutMillis: 2_000,
  statement_timeout: 2_000,
});
pool.on("error", () => console.error("Idle PostgreSQL connection interrupted"));

const sessions = sessionRoutes(pool, institutionalOAuth(process.env));
const universityProvider = entraProvider(process.env);
const universityEligibility =
  universityProvider !== null &&
  process.env.HELPINSIGHTS_UNIVERSITY_ELIGIBILITY === "true";
const liveQuizEnabled = process.env.LIVE_QUIZ_ENABLED === "true";
const formalAssessmentEnabled =
  liveQuizEnabled &&
  universityEligibility &&
  process.env.LIVE_FORMAL_ASSESSMENT_ENABLED === "true";
const publicProvider = publicCreatorProvider(process.env);
if (
  publicProvider &&
  (publicProvider.issuer === universityProvider?.issuer ||
    publicProvider.issuer === process.env.HELPINSIGHTS_OAUTH_ISSUER)
)
  throw new Error("Public and institutional sign-in require different issuers");
if (
  publicProvider &&
  universityProvider &&
  publicProvider.identityDatabase !== universityProvider.identityDatabase
)
  throw new Error("Browser session issuers must share the identity database");
if (
  publicProvider &&
  universityProvider &&
  publicProvider.appOrigin() !== universityProvider.appOrigin()
)
  throw new Error("Browser session issuers must share the application origin");
const identityDatabase =
  universityProvider?.identityDatabase ?? publicProvider?.identityDatabase;
const identityPool = identityDatabase
  ? new pg.Pool({
      connectionString: identityDatabase,
      max: 4,
      connectionTimeoutMillis: 2_000,
      statement_timeout: 2_000,
    })
  : null;
identityPool?.on("error", () =>
  console.error("Idle identity database connection interrupted"),
);
const universitySignIn =
  universityProvider && identityPool
    ? entraSignInRoutes(
        universityProvider,
        {
          async issue(principal, tokenHash, otherHash) {
            return withTransaction(identityPool, async (client) => {
              const { rows } = await client.query<{ issued: boolean }>(
                "SELECT public.issue_university_session($1, $2, $3, $4, $5, $6) AS issued",
                [
                  principal.issuer,
                  principal.subject,
                  tokenHash,
                  principal.groupIds,
                  principal.issuedAt,
                  principal.expiresAt,
                ],
              );
              const issued = rows[0]?.issued === true;
              if (issued && otherHash)
                await client.query(
                  "SELECT public.revoke_public_creator_session($1)",
                  [otherHash],
                );
              return issued;
            });
          },
          async revoke(tokenHash) {
            await identityPool.query(
              "SELECT public.revoke_university_session($1)",
              [tokenHash],
            );
          },
        },
        Boolean(publicProvider),
        formalAssessmentEnabled,
      )
    : null;
const publicCreatorSignIn =
  publicProvider && identityPool
    ? browserSignInRoutes(
        "public",
        publicProvider,
        {
          async issue(principal, tokenHash, otherHash) {
            return withTransaction(identityPool, async (client) => {
              const { rows } = await client.query<{ issued: boolean }>(
                "SELECT public.issue_public_creator_session($1, $2, $3) AS issued",
                [principal.issuer, principal.subject, tokenHash],
              );
              const issued = rows[0]?.issued === true;
              if (issued && otherHash)
                await client.query(
                  "SELECT public.revoke_university_session($1)",
                  [otherHash],
                );
              return issued;
            });
          },
          async revoke(tokenHash) {
            await identityPool.query(
              "SELECT public.revoke_public_creator_session($1)",
              [tokenHash],
            );
          },
        },
        Boolean(universityProvider),
      )
    : null;
const registryGate = syntheticRegistry(process.env);
const syntheticResearchConsent = syntheticConsentEnabled(process.env);
const studiesEnabled = syntheticStudiesEnabled(process.env);
const researchStudies = studiesEnabled ? researchStudyRoutes(pool) : null;
const syntheticInvitationLinks = syntheticInvitationLinksEnabled(process.env);
const invitations = syntheticInvitationLinks
  ? surveyInvitationRoutes(pool)
  : null;
const surveys = surveyRoutes(
  pool,
  registryGate !== null,
  syntheticResearchConsent,
  universityEligibility,
  syntheticInvitationLinks,
);
const respondents = respondentRoutes(
  pool,
  registryGate,
  syntheticResearchConsent,
  universityEligibility,
);
const toolSettings = toolSettingsRoutes(
  pool,
  syntheticResearchConsent,
  studiesEnabled,
);
const publicCreatorApprovals =
  universitySignIn && publicProvider
    ? publicCreatorApprovalRoutes(pool, publicProvider.issuer)
    : null;
const configuredIntegrationEnvironment =
  process.env.HELPINSIGHTS_INTEGRATION_ENV;
const integrationEnvironment =
  process.env.NODE_ENV === "test"
    ? "test"
    : configuredIntegrationEnvironment === "production" &&
        process.env.NODE_ENV === "production"
      ? "production"
      : configuredIntegrationEnvironment === "development" &&
          process.env.NODE_ENV !== "production"
        ? "development"
        : null;
const integrationSettings =
  integrationEnvironment && universitySignIn
    ? integrationSettingsRoutes(pool, integrationEnvironment)
    : null;
const reports = reportRoutes(pool);
const caseHandoffEnabled = syntheticCaseHandoffEnabled(process.env);
const syntheticTicketingDelivery =
  caseHandoffEnabled &&
  process.env.HELPINSIGHTS_DEV_TICKETING_RELAY === "synthetic";
const caseHandoffs = caseHandoffEnabled
  ? caseHandoffRoutes(pool, syntheticTicketingDelivery)
  : null;
const features = featureRoutes(pool);
const templates = templateRoutes(pool);
const retention = retentionRoutes(pool);
const operations = operationsRoutes(pool, (client) =>
  hasCurrentSchema(client, migrations),
);
const recoveryNotices =
  process.env.HELPINSIGHTS_RECOVERY_NOTICES === "1"
    ? recoveryNoticeRoutes(pool)
    : null;
const gameShowEnabled = process.env.LIVE_GAME_SHOW_ENABLED === "true";
const liveQuiz = liveQuizEnabled
  ? createLiveQuiz(
      pool,
      process.env.LIVE_QUIZ_PIN_KEY,
      process.env.LIVE_QUIZ_ORIGIN,
      gameShowEnabled,
      universityProvider?.appOrigin(),
      process.env.LIVE_CLASSROOM_ENABLED === "true",
      formalAssessmentEnabled,
    )
  : undefined;
const [javascript, stylesheet, creatorHelp] = await Promise.all([
  readFile(new URL("../../dist/web/main.js", import.meta.url)),
  readFile(new URL("../../dist/web/main.css", import.meta.url)),
  readFile(new URL("../web/content/creator-help.en.json", import.meta.url)),
]);
const server = createApplication(
  async () => {
    if (!(await hasCurrentSchema(pool, migrations))) return false;
    if (!identityPool) return true;
    const { rows } = await identityPool.query<{ ready: boolean }>(
      "SELECT pg_has_role(current_user, 'helpinsights_identity', 'USAGE') " +
        "AND has_function_privilege(current_user, 'public.issue_university_session(text,text,bytea)', 'EXECUTE') " +
        "AND has_function_privilege(current_user, 'public.issue_university_session(text,text,bytea,uuid[],bigint,bigint)', 'EXECUTE') " +
        "AND NOT has_any_column_privilege(current_user, 'public.university_session_group_memberships', 'SELECT, INSERT, UPDATE') " +
        "AND NOT has_table_privilege(current_user, 'public.university_session_group_memberships', 'DELETE, TRUNCATE, REFERENCES, TRIGGER') " +
        "AND has_function_privilege(current_user, 'public.revoke_university_session(bytea)', 'EXECUTE') " +
        "AND NOT has_any_column_privilege(current_user, 'public.sessions', 'SELECT, INSERT, UPDATE') " +
        "AND NOT has_table_privilege(current_user, 'public.sessions', 'DELETE, TRUNCATE') " +
        "AND NOT has_any_column_privilege(current_user, 'public.institutional_principal_bindings', 'SELECT, INSERT, UPDATE') " +
        "AND NOT has_table_privilege(current_user, 'public.institutional_principal_bindings', 'DELETE, TRUNCATE') " +
        (publicCreatorSignIn
          ? "AND has_function_privilege(current_user, 'public.issue_public_creator_session(text,text,bytea)', 'EXECUTE') " +
            "AND has_function_privilege(current_user, 'public.revoke_public_creator_session(bytea)', 'EXECUTE') " +
            "AND NOT has_any_column_privilege(current_user, 'public.public_creator_approvals', 'SELECT, INSERT, UPDATE') " +
            "AND NOT has_any_column_privilege(current_user, 'public.public_creator_sessions', 'SELECT, INSERT, UPDATE') " +
            "AND NOT has_table_privilege(current_user, 'public.public_creator_approvals', 'DELETE, TRUNCATE') " +
            "AND NOT has_table_privilege(current_user, 'public.public_creator_sessions', 'DELETE, TRUNCATE') "
          : "") +
        "AS ready",
    );
    return rows[0]?.ready === true;
  },
  async (...args) =>
    (universitySignIn ? await universitySignIn(...args) : false) ||
    (publicCreatorSignIn ? await publicCreatorSignIn(...args) : false) ||
    (await sessions(...args)) ||
    (researchStudies ? await researchStudies(...args) : false) ||
    (await features(...args)) ||
    (await surveys(...args)) ||
    (caseHandoffs ? await caseHandoffs(...args) : false) ||
    (await templates(...args)) ||
    (await respondents(...args)) ||
    (invitations ? await invitations(...args) : false) ||
    (await reports(...args)) ||
    (await operations(...args)) ||
    (recoveryNotices ? await recoveryNotices(...args) : false) ||
    (await toolSettings(...args)) ||
    (publicCreatorApprovals ? await publicCreatorApprovals(...args) : false) ||
    (integrationSettings ? await integrationSettings(...args) : false) ||
    (await retention(...args)) ||
    (liveQuiz ? await liveQuiz.route(...args) : false),
  { javascript, stylesheet, creatorHelp },
  Boolean(liveQuiz),
  gameShowEnabled,
  Boolean(universitySignIn),
  (!universitySignIn && !publicCreatorSignIn) ||
    process.env.NODE_ENV === "test",
  caseHandoffs !== null,
  Boolean(publicCreatorSignIn),
  Boolean(recoveryNotices),
  syntheticTicketingDelivery,
  formalAssessmentEnabled,
  syntheticInvitationLinks,
  studiesEnabled,
);
const closeLiveSockets = liveQuiz?.attachSockets(server);
server.listen(3000, "0.0.0.0", () =>
  console.log("HELPInsights listening on port 3000"),
);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    closeLiveSockets?.();
    server.close(() => void Promise.all([pool.end(), identityPool?.end()]));
  });
}
