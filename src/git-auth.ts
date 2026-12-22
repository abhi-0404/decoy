const GITHUB = "http.https://github.com/.extraheader";

/** The token as git sends it in a basic authorization header. It is as secret as the token. */
export function basicCredential(token: string): string {
  return Buffer.from(`x-access-token:${token}`).toString("base64");
}

/**
 * Git settings passed in the environment, so the token is in no argument or file. The header is bound to
 * github.com, any header set elsewhere is cleared first, and redirects are not followed.
 */
export function authEnvironment(token: string): NodeJS.ProcessEnv {
  if (token === "") return {};
  const settings: readonly (readonly [string, string])[] = [
    [GITHUB, ""],
    [GITHUB, `AUTHORIZATION: basic ${basicCredential(token)}`],
    ["http.followRedirects", "false"],
  ];
  const pairs = settings.flatMap(([key, value], index) => [
    [`GIT_CONFIG_KEY_${index}`, key],
    [`GIT_CONFIG_VALUE_${index}`, value],
  ]);
  return { GIT_CONFIG_COUNT: String(settings.length), ...Object.fromEntries(pairs) };
}

export function withoutToken(text: string, token: string): string {
  if (token === "") return text;
  return text.replaceAll(token, "[redacted]").replaceAll(basicCredential(token), "[redacted]");
}
