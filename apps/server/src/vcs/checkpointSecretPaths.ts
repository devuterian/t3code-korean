/**
 * Korean fork: checkpoints leave out untracked files that look like credentials, and restores keep
 * them, so a `.env` never lands in `.git/objects` on its own. Files Git already tracks are captured
 * and restored as before. A turn that rewrites such a file cannot be rewound for that file.
 */
const SECRET_GLOBS = [
  ".env",
  ".env.*",
  "*.pem",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "credentials.json",
  "service-account*.json",
] as const;

/** Templates such as `.env.example` hold no secrets and checkpoint as usual. */
const TEMPLATE_NAMES = [".env.example", ".env.sample", ".env.template", ".env.dist"] as const;

export const isCheckpointSecretTemplate = (relativePath: string) =>
  TEMPLATE_NAMES.some((name) => relativePath === name || relativePath.endsWith(`/${name}`));

/** Pathspecs that match those files in any folder. */
export const checkpointSecretPathspecs: ReadonlyArray<string> = SECRET_GLOBS.map(
  (glob) => `:(glob)**/${glob}`,
);

/** `git clean` arguments that keep those files, but not templates, when a restore cleans. */
export const checkpointSecretCleanExcludes: ReadonlyArray<string> = [
  ...SECRET_GLOBS.flatMap((glob) => ["-e", glob]),
  ...TEMPLATE_NAMES.flatMap((name) => ["-e", `!${name}`]),
];
