import { browserOrigin, oidcCodeProvider } from "./entra-provider.ts";

const syntheticIssuer = "http://public-oidc-simulator:3002";

export function publicCreatorBrowserOrigin(
  env: NodeJS.ProcessEnv,
  host?: string,
) {
  return browserOrigin(env.HELPINSIGHTS_PUBLIC_OIDC_ORIGIN, env.NODE_ENV, host);
}

function httpsUrl(value: string | undefined) {
  if (!value || value.length > 255) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.href === value || url.origin === value)
      ? url
      : null;
  } catch {
    return null;
  }
}

export function publicCreatorProvider(env: NodeJS.ProcessEnv) {
  const {
    HELPINSIGHTS_PUBLIC_OIDC_ISSUER: issuer,
    HELPINSIGHTS_PUBLIC_OIDC_CLIENT_ID: clientId,
    HELPINSIGHTS_PUBLIC_OIDC_CLIENT_SECRET: secret,
    HELPINSIGHTS_PUBLIC_OIDC_ORIGIN: origin,
    HELPINSIGHTS_PUBLIC_OIDC_DATABASE_URL: identityDatabase,
    HELPINSIGHTS_PUBLIC_OIDC_AUTHORIZATION_ENDPOINT: authorization,
    HELPINSIGHTS_PUBLIC_OIDC_TOKEN_ENDPOINT: token,
    HELPINSIGHTS_PUBLIC_OIDC_JWKS_URI: jwks,
    HELPINSIGHTS_TEST_PUBLIC_OIDC_BROWSER_ORIGIN: syntheticBrowser,
  } = env;
  if (
    [
      issuer,
      clientId,
      secret,
      origin,
      identityDatabase,
      authorization,
      token,
      jwks,
    ].every((value) => value === undefined)
  )
    return null;

  if (!issuer || !clientId || !secret || !identityDatabase)
    throw new Error("Incomplete public creator sign-in configuration");

  const synthetic = env.NODE_ENV === "test" && origin === "loopback-test";
  const issuerUrl = httpsUrl(issuer);
  if (
    synthetic
      ? issuer !== syntheticIssuer ||
        !syntheticBrowser ||
        !/^http:\/\/oidc\.helpinsights\.test:\d{1,5}$/.test(syntheticBrowser) ||
        [authorization, token, jwks].some((value) => value !== undefined)
      : !issuerUrl ||
        !publicCreatorBrowserOrigin(env) ||
        ![authorization, token, jwks].every(
          (value) => httpsUrl(value)?.origin === issuerUrl.origin,
        )
  )
    throw new Error("Invalid public creator sign-in origin or endpoints");

  const provider = oidcCodeProvider(
    {
      issuer,
      authorization_endpoint: synthetic
        ? syntheticBrowser + "/authorize"
        : authorization,
      token_endpoint: synthetic ? syntheticIssuer + "/token" : token,
      jwks_uri: synthetic ? syntheticIssuer + "/keys" : jwks,
    },
    clientId,
    secret,
    synthetic,
  );
  return {
    issuer,
    identityDatabase,
    appOrigin: (host?: string) => publicCreatorBrowserOrigin(env, host),
    authorization: provider.authorization,
    async exchange(
      callback: URL,
      attempt: Parameters<typeof provider.exchange>[1],
    ) {
      const claims = await provider.exchange(callback, attempt);
      return claims
        ? {
            issuer,
            subject: claims.sub,
            groupIds: [],
            issuedAt: claims.iat,
            expiresAt: claims.exp,
          }
        : null;
    },
  };
}
