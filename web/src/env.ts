/** The Worker's bindings and the signed-in user, shared by every route. */
export interface Env {
  DB: D1Database;
  AI?: Ai;
  DATA_KEY: string;           // secret: encrypts saved searches and health details, and keys the IP hash
  SNAPSHOT_URL?: string;      // offline sample used when ClinicalTrials.gov can't be reached
}

export interface User { id: string; name: string; created_at: number }
