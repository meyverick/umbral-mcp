import pkg from "../package.json" with { type: "json" };

export const SERVER_NAME = "umbral";
export const VERSION: string = pkg.version;

const repositoryUrl: string =
  typeof pkg.repository?.url === "string"
    ? pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "")
    : "https://github.com/meyverick/umbral-mcp";

/** Descriptive User-Agent sent on every upstream request (terms rule 5). */
export const USER_AGENT = `umbral-mcp/${VERSION} (+${repositoryUrl})`;
