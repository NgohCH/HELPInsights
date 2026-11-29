import { randomUUID } from "node:crypto";
import { definition, surveyFixture } from "./survey.ts";

export function retentionInboxFixture() {
  const fixture = surveyFixture();
  const { sql, workspace, outside, retentionPolicy } = fixture;
  const surveys = Array.from(
    { length: 14 },
    () => "f" + randomUUID().slice(1),
  ).sort();
  const titles = surveys.map((_, index) => "Due survey " + (index + 1));
  titles[10] = "Student games night";
  titles[11] = "Campus workshop feedback";
  const values = surveys
    .map(
      (id, index) =>
        `('${id}','${workspace}','${titles[index]}','anonymous','published','${retentionPolicy}')`,
    )
    .join(",");
  const ids = surveys.map((id) => `'${id}'`).join(",");
  sql(`UPDATE public.retention_policies SET notice_days=days_after_close WHERE id='${retentionPolicy}';
    INSERT INTO public.workspace_memberships(workspace_id,user_id,role)
      SELECT '${outside}',user_id,'owner' FROM public.workspace_memberships WHERE workspace_id='${workspace}';
    INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id) VALUES ${values};
    INSERT INTO public.survey_versions(survey_id,version,definition,hash)
      SELECT id,1,$fixture$${JSON.stringify(definition)}$fixture$,repeat('a',64) FROM public.surveys WHERE id IN (${ids});
    INSERT INTO public.distributions(token_hash,survey_version_id)
      SELECT decode(replace(id::text,'-','') || replace(id::text,'-',''),'hex'),id
      FROM public.survey_versions WHERE survey_id IN (${ids});
    SELECT r.outcome FROM public.distributions d JOIN public.survey_versions v ON v.id=d.survey_version_id
      CROSS JOIN LATERAL public.accept_response(d.token_hash,v.id,decode(repeat('1',64),'hex'),decode(repeat('2',64),'hex'),'[{"questionId":"rating","value":"useful"}]') r
      WHERE v.survey_id='${surveys[10]}';
    UPDATE public.surveys SET status='closed' WHERE id IN (${ids});
    INSERT INTO public.surveys(id,workspace_id,title,privacy_mode,status,retention_policy_id)
      SELECT ('0' || substr(gen_random_uuid()::text,2))::uuid,'${workspace}','Catalogue draft ' || i,'anonymous','draft','${retentionPolicy}' FROM generate_series(1,26) i;
    UPDATE public.surveys SET expiry_at=now()-interval '1 day' WHERE id='${surveys[12]}';
    UPDATE public.owner_retention_notices SET due_at=now()-interval '2 days',expiry_at=(SELECT expiry_at FROM public.surveys WHERE id=survey_id) WHERE survey_id='${surveys[12]}';
    UPDATE public.owner_retention_notices SET due_at=now()+interval '1 day' WHERE survey_id='${surveys[13]}';
    INSERT INTO public.retention_holds(survey_id,approved_by,reason,evidence_reference,applied_at,expires_at)
      SELECT s.id,user_id,'legal',gen_random_uuid(),now(),now()+interval '100 days' FROM public.workspace_memberships CROSS JOIN (VALUES ('${surveys[0]}'::uuid),('${surveys[10]}'::uuid)) s(id) WHERE workspace_id='${workspace}' AND role='owner'`);
  return { ...fixture, surveys };
}
