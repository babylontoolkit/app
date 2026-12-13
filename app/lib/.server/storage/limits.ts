/**
 * The largest project source the platform unpacks for one request (SPEC §5): the default of
 * `GIT_CLONE_MAX_MB`. Source is never stored; it passes through to the user's computer.
 *
 * A published build has its own limit (`BUILD_MAX_MB`), because it is stored and served on every play.
 */
export const DEFAULT_PROJECT_SOURCE_MAX_MB = 256;
