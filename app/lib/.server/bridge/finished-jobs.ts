/**
 * Reporting finished desktop jobs to the chat (SPEC §4.17), and the moment their output leaves the server.
 *
 * A turn READS the output into its note, and only once the message carrying that note has been accepted does it
 * CONFIRM — which stamps the jobs and empties their stored text. A send that fails leaves every job as it was, so
 * the next turn reports it again.
 *
 * ⚠️ Never stamp on the read. The provider refuses a message now and then ("529 overloaded"), and output emptied
 * before that is gone for good while the job claims to have been reported. Reporting a job twice is the cheap
 * mistake; losing its output is the expensive one.
 */
import { createScopedLogger } from '~/utils/logger';
import { withJobLock } from './service';
import { getBridgeStore, reportedJob, type BridgeJobRow, type BridgeStore } from './store';

const logger = createScopedLogger('bridge.finished-jobs');

/** Jobs one turn's note may report, out of the newest ones that are read. */
const JOBS_PER_NOTE = 10;
const RECENT_JOBS_READ = 25;

/**
 * How long a finished job's output may wait to be reported. A busy turn can finish more jobs than the notes
 * after it ever reach, and those would otherwise keep their output for good.
 */
export const UNREPORTED_JOB_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** How long a turn that neither confirms nor releases (it never started) keeps its jobs from other turns. */
export const JOB_CLAIM_MS = 10 * 60 * 1000;

/** One turn's finished jobs, and what became of the message that carries them. Call exactly one of the two. */
export interface FinishedJobsReport {
  /** The jobs with their text, oldest first. */
  jobs: BridgeJobRow[];

  /** The message was accepted: stamps the jobs and empties their stored text. Never throws. */
  confirm(): Promise<void>;

  /** The turn ended without its message being accepted: the next turn reports the jobs. No-op once confirmed. */
  release(): void;
}

/** The report of a turn with no computer to speak of: reads nothing, and settles nothing. */
export const NO_FINISHED_JOBS: FinishedJobsReport = {
  jobs: [],
  confirm: async () => undefined,
  release: () => undefined,
};

interface JobClaim {
  owner: symbol;
  expiresAt: number;
}

/**
 * Which turn in flight is reporting each job, so two turns at once do not both report it. In memory, like the
 * relay: it runs on ONE server instance, and a claim lost in a restart only repeats a report.
 */
const claims = new Map<string, JobClaim>();

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Claims a job for one turn, unless another turn holds it. Synchronous, so two turns cannot both pass. */
function claimJob(jobId: string, owner: symbol): boolean {
  const held = claims.get(jobId);

  if (held && held.expiresAt > Date.now()) {
    return false;
  }

  claims.set(jobId, { owner, expiresAt: Date.now() + JOB_CLAIM_MS });

  return true;
}

/** Gives back the jobs a turn still holds; a claim that expired and went to another turn is left alone. */
function dropClaims(jobs: BridgeJobRow[], owner: symbol): void {
  for (const job of jobs) {
    if (claims.get(job.id)?.owner === owner) {
      claims.delete(job.id);
    }
  }
}

/** Stamps one job and empties its text in the same write. A failure leaves the job to be reported again. */
async function markReported(jobId: string, reportedAt: string, store: BridgeStore): Promise<void> {
  try {
    await withJobLock(jobId, async () => {
      const current = await store.getJob(jobId);

      if (current && !current.reportedAt) {
        await store.putJob(reportedJob(current, reportedAt));
      }
    });
  } catch (error) {
    logger.warn(`Job ${jobId} could not be marked as reported: ${errorText(error)}`);
  }
}

/** Empties the jobs no note will reach any more. A failure only means the next turn tries again. */
async function expireOldJobs(projectId: string, now: number, store: BridgeStore): Promise<void> {
  const finishedBefore = new Date(now - UNREPORTED_JOB_KEEP_MS).toISOString();

  try {
    await store.expireUnreportedJobs(projectId, finishedBefore, new Date(now).toISOString());
  } catch (error) {
    logger.warn(`Old job output of ${projectId} not cleared: ${errorText(error)}`);
  }
}

/** The report of `jobs`, which `owner` has claimed. */
function createReport(projectId: string, jobs: BridgeJobRow[], owner: symbol, store: BridgeStore): FinishedJobsReport {
  let isConfirmed = false;

  return {
    jobs,
    confirm: async () => {
      if (isConfirmed) {
        return;
      }

      isConfirmed = true;

      const now = Date.now();

      for (const job of jobs) {
        await markReported(job.id, new Date(now).toISOString(), store);
      }

      /* Here and not on the read: an old job this note carried must survive a send that fails. */
      await expireOldJobs(projectId, now, store);
      dropClaims(jobs, owner);
    },
    release: () => {
      if (!isConfirmed) {
        dropClaims(jobs, owner);
      }
    },
  };
}

/**
 * Reads the jobs that finished since the last turn, for that turn's note. Nothing is stamped or emptied until
 * the caller confirms. Never throws: with the store down there is simply nothing to report.
 * @param projectId - The project whose jobs are reported.
 * @param context - The Remix context the bridge store is read through.
 * @returns Up to `JOBS_PER_NOTE` jobs that no other turn in flight is reporting, and how to settle them.
 */
export async function readFinishedJobs(projectId: string, context: unknown): Promise<FinishedJobsReport> {
  try {
    const store = getBridgeStore(context);
    const owner = Symbol(projectId);
    const recent = await store.listJobs(projectId, RECENT_JOBS_READ);
    const jobs = recent
      .filter((row) => row.finishedAt && !row.reportedAt)
      .slice(0, JOBS_PER_NOTE)
      .filter((row) => claimJob(row.id, owner));

    // listJobs is newest first; the note reads in the order things happened.
    return createReport(projectId, jobs.reverse(), owner, store);
  } catch (error) {
    logger.warn(`Finished jobs of ${projectId} not read: ${errorText(error)}`);

    return NO_FINISHED_JOBS;
  }
}

/** Forgets every claim (tests). */
export function resetJobClaimsForTests(): void {
  claims.clear();
}
