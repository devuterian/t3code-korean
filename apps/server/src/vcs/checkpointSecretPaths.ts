/**
 * Korean fork: checkpoints leave out untracked files that look like credentials, and restores keep
 * them, so a `.env` never lands in `.git/objects` on its own.
 * Files Git already tracks are captured and restored as before.
 */
const SECRET_GLOBS = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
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

/** Pathspecs that match those files in any folder. */
export const checkpointSecretPathspecs: ReadonlyArray<string> = SECRET_GLOBS.map(
  (glob) => `:(glob)**/${glob}`,
);

/** `git clean` arguments that keep those files when a restore cleans the workspace. */
export const checkpointSecretCleanExcludes: ReadonlyArray<string> = SECRET_GLOBS.flatMap((glob) => [
  "-e",
  glob,
]);
