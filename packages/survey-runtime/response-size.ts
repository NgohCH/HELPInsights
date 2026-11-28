export const maxJsonRequestBytes = 65_536;

export function assertSurveyResponseSize(body: object) {
  if (
    new TextEncoder().encode(JSON.stringify(body)).length > maxJsonRequestBytes
  )
    throw new Error(
      "Your answers are too large to submit together. Shorten one or more text answers and try again.",
    );
}
